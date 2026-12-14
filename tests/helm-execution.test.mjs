import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test } from 'node:test'
import { buildSync } from 'esbuild'

const fixture = mkdtempSync(join(tmpdir(), 'helm-jobs-'))
after(() => rmSync(fixture, { recursive: true, force: true }))
const bundle = join(fixture, 'jobs.cjs')
buildSync({
  stdin: { contents: [
    'export * from "./services/execution/jobs";',
    'export * from "./services/execution/catalog";',
    'export * from "./adapters/managed-job-process";',
    'export * from "./adapters/claude-job";',
    'export * from "./core/platform-adapter-core/contract";',
  ].join('\n'), resolveDir: resolve('.') },
  outfile: bundle, bundle: true, platform: 'node', format: 'cjs',
})
const { jobManager, jobCatalog, managedJobProcess, claudeJobRoute, nativeOperations } = createRequire(import.meta.url)(bundle)
const scope = { projectId: 'project', workspaceId: 'first' }
const authority = { scope, allowedEffects: ['delivery', 'spawn', 'read'], capabilities: ['jobs.manage', 'jobs.profile:sample'] }
const other = { ...authority, scope: { ...scope, workspaceId: 'second' } }
const completion = (job, changes = {}) => ({
  jobId: job.jobId, requestId: job.requestId, exitCode: 0, error: false, output: 'result', ...changes,
})
const input = { enum: ['ok', 'hang', 'exit', 'error', 'schema', 'wrong'] }

function newHost(route, overrides = {}) {
  const directory = mkdtempSync(join(fixture, 'journal-'))
  const config = {
    directory, limit: 1, profiles: new Map([
      ['sample', { input, output: { type: 'string' }, route, allowChildren: true }],
    ]),
    resolveWorkspace: scope => ({ scope, root: directory }),
    ...overrides,
  }
  return { host: jobManager(config), config }
}

function submit(host, requestId, changes = {}, caller = authority, parent) {
  return host.submit({
    profile: 'sample', input: 'ok', deadline: Date.now() + 10_000, requestId, ...changes,
  }, caller, parent)
}

async function statusIs(host, job, expected) {
  const until = Date.now() + 5000
  let status
  do {
    status = host.status(job.jobId, authority)
    if (status.status === expected) return status
    await delay(10)
  } while (Date.now() < until)
  assert.equal(status.status, expected, JSON.stringify(status))
}

test('native bridge derives scope, effects, profile and parent from authority', async () => {
  let launched = 0
  const { host } = newHost({ kind: 'native', run: async job => { launched++; return completion(job) } })
  const catalog = jobCatalog(host)
  const reader = { ...authority, allowedEffects: ['read'] }
  assert.deepEqual(nativeOperations(catalog, reader).map(operation => operation.name), ['helm_jobs_status'])
  const request = { protocolVersion: 1, schemaVersion: 1, requestId: 'wire', scope, operation: 'jobs.submit',
    input: { requestId: 'job', profile: 'sample', deadline: Date.now() + 8000, input: 'ok' } }
  assert.equal((await catalog.dispatch(request, other)).error.code, 'scope-mismatch')
  assert.equal((await catalog.dispatch(request, reader)).error.code, 'effect-denied')
  assert.equal((await catalog.dispatch({ ...request, input: { ...request.input, cwd: '/elsewhere' } }, authority))
    .error.code, 'invalid-input')
  assert.equal((await catalog.dispatch(request, { ...authority, capabilities: ['jobs.manage'] }))
    .result.error, 'capability-unavailable')
  assert.equal((await jobCatalog(host, 'unbound-parent').dispatch(request, authority)).result.error, 'delegation-denied')
  assert.equal(launched, 0)
  const response = await catalog.dispatch(request, authority)
  await statusIs(host, response.result, 'succeeded')
  assert.equal(launched, 1)
})

test('controlled process validates correlated output, exit and error flag', async () => {
  const route = managedJobProcess({ executable: process.execPath, args: ['-e', `
    let stdin = '';
    process.stdin.on('data', data => stdin += data);
    process.stdin.on('end', () => {
      const job = JSON.parse(stdin);
      if (job.input === 'exit') process.exitCode = 4;
      if (job.input === 'hang') return setInterval(() => {}, 1000);
      process.stdout.write(JSON.stringify({
        jobId: job.input === 'wrong' ? 'other' : job.jobId, requestId: job.requestId,
        error: job.input === 'error', output: job.input === 'schema' ? [] : process.cwd()
      }));
    });
  `], env: {} })
  const { host, config } = newHost(route)
  const success = await statusIs(host, submit(host, 'ok'), 'succeeded')
  assert.equal(success.output, realpathSync(config.directory))
  for (const key of ['exit', 'error', 'wrong', 'schema']) {
    const failed = await statusIs(host, submit(host, key, { input: key }), 'failed')
    assert.equal(failed.reason, key === 'schema' ? 'invalid-output' : 'provider-error')
  }
  const timed = submit(host, 'timeout', { input: 'hang', deadline: Date.now() + 150 })
  await statusIs(host, timed, 'timed-out')
  const cancelled = submit(host, 'cancel', { input: 'hang' })
  await delay(30)
  host.cancel(cancelled.jobId, authority)
  await statusIs(host, cancelled, 'cancelled')
})

test('Claude print fixture requires fresh tool-free args and a successful structured result',
  { skip: process.platform === 'win32' }, async () => {
  const executable = join(fixture, 'claude-fixture')
  writeFileSync(executable, '#!/usr/bin/env node\n' + `
    const flags = process.argv.slice(2);
    for (const key of ['--bare', '--no-session-persistence', '--strict-mcp-config', '--json-schema']) {
      if (!flags.includes(key)) process.exit(2);
    }
    if (flags[flags.indexOf('--tools') + 1] !== '' || flags.includes('--resume')) process.exit(2);
    let text = '';
    process.stdin.on('data', data => text += data);
    process.stdin.on('end', () => {
      const { jobId, requestId, input } = JSON.parse(text);
      const result = { type: 'result', subtype: 'success', is_error: input === 'error' };
      if (input !== 'schema') result.structured_output = {
        jobId, requestId: input === 'wrong' ? 'other' : requestId, output: input,
      };
      process.stdout.write(JSON.stringify(result));
    });
  `, { mode: 0o700 })
  const { host } = newHost(claudeJobRoute({ executable, env: { PATH: process.env.PATH } }))
  assert.equal((await statusIs(host, submit(host, 'claude-ok'), 'succeeded')).output, 'ok')
  for (const key of ['error', 'schema', 'wrong']) {
    await statusIs(host, submit(host, 'claude-' + key, { input: key }), 'failed')
  }
})

test('scoped idempotence survives restart and recovery only inspects original job', async () => {
  let calls = 0
  const route = {
    kind: 'native',
    run: async () => { calls++; throw new Error('transport lost') },
    recover: async job => completion(job),
  }
  const { host, config } = newHost(route)
  const deadline = Date.now() + 8000
  const first = submit(host, 'retry', { deadline })
  await statusIs(host, first, 'unknown')
  const restarted = jobManager(config)
  const queued = submit(restarted, 'next')
  assert.equal(queued.status, 'queued')
  assert.equal(submit(restarted, 'retry', { deadline }).jobId, first.jobId)
  assert.equal(submit(restarted, 'retry', { deadline, input: 'exit' }).error, 'request-id-conflict')
  assert.equal(restarted.status(first.jobId, other).error, 'job-unavailable')
  assert.equal((await restarted.recover(first.jobId, other)).error, 'job-unavailable')
  assert.equal(calls, 1)
  assert.equal((await restarted.recover(first.jobId, authority)).output, 'result')
  await statusIs(restarted, queued, 'unknown')
  assert.equal(calls, 2)
})

test('one reserved slot covers queued cancellation and a child until verified termination', async () => {
  const running = []
  const route = {
    kind: 'native',
    run: (job, signal) => new Promise(resolve => running.push({ job, signal, resolve })),
  }
  const { host } = newHost(route)
  const deadline = Date.now() + 8000
  const parent = submit(host, 'parent', { deadline })
  const child = submit(host, 'child', { deadline }, authority, parent.jobId)
  const peer = submit(host, 'peer')
  const extra = submit(host, 'extra')
  assert.equal(child.status, 'queued')
  assert.equal(peer.status, 'queued')
  assert.equal(submit(host, 'unbound', {}, other, parent.jobId).error, 'delegation-denied')
  assert.equal(host.cancel(extra.jobId, authority).status, 'cancelled')
  await delay(0)
  assert.equal(running.length, 1)
  assert.equal(host.cancel(parent.jobId, authority).status, 'unknown')
  assert.equal(running[0].signal.aborted, true)
  assert.equal(host.status(child.jobId, authority).status, 'cancelled')
  assert.equal(host.status(peer.jobId, authority).status, 'queued')
  running[0].resolve(completion(running[0].job))
  await statusIs(host, parent, 'cancelled')
  assert.equal(running.length, 2)
  running[1].resolve(completion(running[1].job))
  await statusIs(host, peer, 'succeeded')
})

test('nested jobs use their own slots and recheck binding when dequeued', async () => {
  const running = []
  let available = true
  const { host } = newHost({
    kind: 'native',
    run: job => new Promise(resolve => running.push({ job, resolve })),
  }, {
    limit: 2,
    resolveWorkspace: scope => available ? { scope, root: fixture } : undefined,
  })
  const deadline = Date.now() + 8000
  const parent = submit(host, 'parent', { deadline })
  const child = submit(host, 'child', { deadline }, authority, parent.jobId)
  const extra = submit(host, 'queued', { deadline }, authority, parent.jobId)
  assert.equal(child.status, 'running')
  assert.equal(extra.status, 'queued')
  assert.equal(submit(host, 'denied', {}, { ...authority, capabilities: ['jobs.manage'] }).error, 'capability-unavailable')
  await delay(0)
  assert.deepEqual(running.map(({ job }) => job.jobId), [parent.jobId, child.jobId])
  available = false
  running[1].resolve(completion(running[1].job))
  assert.equal((await statusIs(host, extra, 'failed')).reason, 'scope-mismatch')
  running[0].resolve(completion(running[0].job))
  await statusIs(host, parent, 'succeeded')
})

test('queued jobs retain their submission runtime across an update and new jobs use the new pin', async () => {
  const running = []
  const runtime = { root: fixture, manifest: 'a'.repeat(64), release: '1.0.0', projectLockSha256: 'b'.repeat(64) }
  const { host } = newHost({
    kind: 'native', run: job => new Promise(resolve => running.push({ job, resolve })),
  }, { resolveWorkspace: scope => ({ scope, root: fixture, runtime }) })
  const first = submit(host, 'first')
  submit(host, 'queued')
  runtime.release = '1.1.0'
  const last = submit(host, 'last')
  assert.equal('runtime' in first, false)
  for (const index of [0, 1, 2]) {
    await delay(0)
    const { job, resolve } = running[index]
    assert.equal(job.runtime.release, index === 2 ? '1.1.0' : '1.0.0')
    resolve(completion(job))
  }
  await statusIs(host, last, 'succeeded')
})
