import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AnySchema } from 'ajv'
import type { Authority } from '../../core/runtime-core/catalog'
import { sameScope, validator } from '../../core/runtime-core/protocol'
import type { InstalledRuntime } from '../../core/runtime-core/release'
import type { Scope } from '../../core/runtime-core/protocol'

const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' }
export const jobInputSchema = {
  type: 'object', additionalProperties: false,
  required: ['requestId', 'profile', 'deadline', 'input'],
  properties: {
    requestId: id, profile: id,
    deadline: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    input: {},
  },
}
type Submission = { requestId: string, profile: string, deadline: number, input: unknown }
const validSubmission = validator.compile<Submission>(jobInputSchema)

type Ticket = {
  schemaVersion: 1, jobId: string, requestId: string, scope: Scope,
  profile: string, deadline: number, parentJobId?: string, runtime?: InstalledRuntime,
}
// A returned completion attests the whole job has stopped. Throw on uncertain transport or exit.
export type JobCompletion = {
  jobId: string, requestId: string, exitCode: number | null, error: boolean, output?: unknown,
}
type Invocation = Ticket & { cwd: string, input: unknown }
export type JobRoute = {
  kind: 'native' | 'process',
  run: (job: Invocation, signal: AbortSignal) => Promise<JobCompletion>,
  recover?: (job: Ticket, signal: AbortSignal) => Promise<JobCompletion | undefined>,
}
export type JobProfile = {
  input: AnySchema, output: AnySchema, route: JobRoute, allowChildren?: boolean,
}
type State = 'queued' | 'running' | 'unknown' | 'succeeded' | 'failed' | 'cancelled' | 'timed-out'
type Record = Ticket & {
  fingerprint: string, status: State, stop?: 'cancelled' | 'timed-out', reason?: string, output?: unknown,
}
const holdsSlot = ({ status }: Record) => status === 'running' || status === 'unknown'
const terminal = (record: Record) => record.status !== 'queued' && !holdsSlot(record)
const maxPayloadBytes = 128 * 1024
function encode(value: unknown) {
  const data = JSON.stringify(value)
  if (data === undefined || Buffer.byteLength(data) > maxPayloadBytes) throw new Error('Invalid job payload')
  return data
}
function ticket({ fingerprint, status, stop, reason, output, ...rest }: Record): Ticket {
  return rest
}
function receipt({ fingerprint, stop, runtime, ...rest }: Record) {
  return structuredClone(rest)
}

// One managing host owns the journal directory and the limit across its workspaces.
export function jobManager(options: {
  directory: string, limit: number, profiles: ReadonlyMap<string, JobProfile>,
  resolveWorkspace: (scope: Scope) => { scope: Scope, root: string, runtime?: InstalledRuntime } | undefined,
}) {
  if (!Number.isSafeInteger(options.limit) || options.limit < 1) throw new Error('Invalid job limit')
  const profiles = new Map(Array.from(options.profiles, ([name, profile]) => [name, {
    route: { ...profile.route }, allowChildren: profile.allowChildren,
    accepts: validator.compile(profile.input), produces: validator.compile(profile.output),
  }]))
  const jobs = new Map<string, Record>()
  const requests = new Map<string, Record>()
  const pending = new Map<string, { input: unknown, controller: AbortController, timer: ReturnType<typeof setTimeout> }>()
  const recovering = new Set<string>()
  const key = (scope: Scope, requestId: string) => JSON.stringify([scope.projectId, scope.workspaceId, requestId])
  const path = (id: string) => join(options.directory, id + '.json')
  function save(record: Record, change: Partial<Record> = {}) {
    const next = { ...record, ...change }
    const temporary = path(record.jobId) + '.' + randomUUID()
    try {
      writeFileSync(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
      renameSync(temporary, path(record.jobId))
    } finally {
      rmSync(temporary, { force: true })
    }
    Object.assign(record, change)
  }

  for (const file of readdirSync(options.directory)) {
    if (!/^[\da-f-]{36}\.json$/.test(file)) continue
    const record: Record = JSON.parse(readFileSync(join(options.directory, file), 'utf8'))
    if (record.schemaVersion !== 1 || file !== record.jobId + '.json' ||
        !['queued', 'running', 'unknown', 'succeeded', 'failed', 'cancelled', 'timed-out'].includes(record.status) ||
        requests.has(key(record.scope, record.requestId))) throw new Error('Invalid job journal')
    if (record.status === 'queued') save(record, { status: 'failed', reason: 'host-restarted-before-start' })
    if (record.status === 'running') save(record, { status: 'unknown', reason: 'completion-unconfirmed' })
    jobs.set(record.jobId, record)
    requests.set(key(record.scope, record.requestId), record)
  }

  function finish(record: Record, result: JobCompletion) {
    if (result?.jobId !== record.jobId || result.requestId !== record.requestId ||
        (result.exitCode !== null && !Number.isSafeInteger(result.exitCode)) || typeof result.error !== 'boolean') {
      save(record, { status: 'unknown', reason: 'unmatched-completion' })
    } else if (record.stop) {
      save(record, { status: record.stop, reason: undefined })
    } else if (result.exitCode !== 0 || result.error) {
      save(record, { status: 'failed', reason: 'provider-error' })
    } else {
      let output: unknown
      try { output = JSON.parse(encode(result.output)) } catch { /* Invalid output fails schema validation below. */ }
      const produces = profiles.get(record.profile)?.produces
      if (output === undefined || !produces?.(output)) save(record, { status: 'failed', reason: 'invalid-output' })
      else save(record, { status: 'succeeded', output, reason: undefined })
    }
  }

  function releaseInput(record: Record) {
    clearTimeout(pending.get(record.jobId)?.timer)
    pending.delete(record.jobId)
  }

  function stop(record: Record, reason: NonNullable<Record['stop']>) {
    if (terminal(record) || record.stop) return
    save(record, record.status === 'queued' ? { status: reason } :
      { status: 'unknown', stop: reason, reason: 'completion-unconfirmed' })
    const active = pending.get(record.jobId)
    active?.controller.abort()
    if (terminal(record)) releaseInput(record)
    for (const child of jobs.values()) if (child.parentJobId === record.jobId) stop(child, reason)
  }

  async function run(record: Record, active: NonNullable<ReturnType<typeof pending.get>>) {
    try {
      if (record.deadline <= Date.now()) stop(record, 'timed-out')
      if (active.controller.signal.aborted) {
        save(record, { status: record.stop, reason: undefined })
        return
      }
      let binding: ReturnType<typeof options.resolveWorkspace>
      try { binding = options.resolveWorkspace(record.scope) } catch { /* Reject unavailable binding. */ }
      if (!binding || !sameScope(binding.scope, record.scope)) {
        save(record, { status: 'failed', reason: 'scope-mismatch' })
        return
      }
      const result = await profiles.get(record.profile)!.route.run(
        { ...structuredClone(ticket(record)), cwd: binding.root, input: active.input }, active.controller.signal)
      if (Date.now() >= record.deadline && !record.stop) stop(record, 'timed-out')
      finish(record, result)
    } catch {
      save(record, { status: 'unknown', reason: 'completion-unconfirmed' })
    } finally {
      releaseInput(record)
      drain()
    }
  }

  function drain() {
    let slots = options.limit - Array.from(jobs.values()).filter(holdsSlot).length
    for (const record of jobs.values()) {
      if (slots <= 0) break
      if (record.status !== 'queued') continue
      const active = pending.get(record.jobId)!
      const parent = record.parentJobId ? jobs.get(record.parentJobId) : undefined
      const reason = record.deadline <= Date.now() ? 'timed-out' :
        parent && parent.status !== 'running' ? 'parent-unavailable' : undefined
      if (reason) {
        save(record, { status: reason === 'timed-out' ? reason : 'failed', reason })
        releaseInput(record)
        continue
      }
      save(record, { status: 'running' })
      slots--
      queueMicrotask(() => { void run(record, active) })
    }
  }

  function authorized(authority: Authority, effect: 'read' | 'spawn') {
    return authority.scope && authority.allowedEffects.includes(effect) && authority.capabilities.includes('jobs.manage')
  }

  function resolve(jobId: string, authority: Authority, effect: 'read' | 'spawn') {
    const record = jobs.get(jobId)
    if (record && authorized(authority, effect) && sameScope(record.scope, authority.scope)) return record
  }

  return {
    submit(value: unknown, authority: Authority, parentJobId?: string) {
      if (!authorized(authority, 'spawn') || !authority.allowedEffects.includes('delivery')) {
        return { error: 'effect-denied' }
      }
      let serialized: string
      let safeValue: unknown
      try {
        serialized = encode(value)
        safeValue = JSON.parse(serialized)
      } catch { return { error: 'invalid-input' } }
      if (!validSubmission(safeValue)) return { error: 'invalid-input' }
      const { requestId, profile, deadline, input } = safeValue
      const { projectId, workspaceId } = authority.scope!
      const scope = { projectId, workspaceId }
      const fingerprint = createHash('sha256').update(JSON.stringify([parentJobId, serialized])).digest('hex')
      const requestKey = key(scope, requestId)
      const existing = requests.get(requestKey)
      if (existing) return existing.fingerprint === fingerprint ? receipt(existing) : { error: 'request-id-conflict' }
      const approved = profiles.get(profile)
      if (!approved || !authority.capabilities.includes('jobs.profile:' + profile)) {
        return { error: 'capability-unavailable' }
      }
      if (!approved.accepts(input) || deadline <= Date.now() || deadline - Date.now() > 120_000) {
        return { error: 'invalid-input' }
      }
      let runtime: InstalledRuntime | undefined
      if (parentJobId) {
        const parent = resolve(parentJobId, authority, 'spawn')
        if (!parent || parent.status !== 'running' || deadline > parent.deadline ||
            !profiles.get(parent.profile)?.allowChildren) return { error: 'delegation-denied' }
        runtime = parent.runtime
      } else {
        let binding: ReturnType<typeof options.resolveWorkspace>
        try { binding = options.resolveWorkspace(scope) } catch { /* Fail closed below. */ }
        if (!binding || !sameScope(binding.scope, scope)) return { error: 'scope-mismatch' }
        runtime = binding.runtime
      }
      const record: Record = {
        schemaVersion: 1, jobId: randomUUID(), requestId, scope, profile, deadline,
        parentJobId, ...(runtime && { runtime: structuredClone(runtime) }), fingerprint, status: 'queued',
      }
      save(record)
      jobs.set(record.jobId, record)
      requests.set(requestKey, record)
      pending.set(record.jobId, {
        input, controller: new AbortController(),
        timer: setTimeout(() => { stop(record, 'timed-out'); drain() }, Math.max(0, deadline - Date.now())),
      })
      drain()
      return receipt(record)
    },
    status(jobId: string, authority: Authority) {
      const record = resolve(jobId, authority, 'read')
      return record ? receipt(record) : { error: 'job-unavailable' }
    },
    cancel(jobId: string, authority: Authority) {
      const record = resolve(jobId, authority, 'spawn')
      if (!record) return { error: 'job-unavailable' }
      stop(record, 'cancelled')
      drain()
      return receipt(record)
    },
    async recover(jobId: string, authority: Authority) {
      const record = resolve(jobId, authority, 'spawn')
      if (!record) return { error: 'job-unavailable' }
      const recover = profiles.get(record.profile)?.route.recover
      if (record.status !== 'unknown' || pending.has(jobId) || recovering.has(jobId) || !recover) return receipt(record)
      recovering.add(jobId)
      try {
        const result = await recover(structuredClone(ticket(record)), AbortSignal.timeout(5_000))
        if (result) finish(record, result)
      } catch {
        // A failed inspection leaves the existing uncertainty and slot intact.
      } finally {
        recovering.delete(jobId)
        drain()
      }
      return receipt(record)
    },
  }
}
