import { constants, accessSync, realpathSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { sameScope } from '../../core/runtime-core/protocol'
import type { Scope } from '../../core/runtime-core/protocol'
import type { Session } from '../../core/platform-adapter-core/contract'

type Informational = { provider: string, sessionId?: string, pid?: number, cwd?: string }
export type Endpoint = Session & {
  endpointId: string
  // The adapter obtains cwd from the current native session, such as OpenCode's session API.
  cwd: string
  expiresAt: number
  version: string
  activeTurnId?: string
}
export type Workspace = { root: string, scope: Scope, head?: string, branch?: string, detached?: boolean }
export type EndpointSelection = Pick<Endpoint, 'endpointId' | 'identity'>

export function findExecutable(name: string, path: string) {
  const filename = process.platform === 'win32' ? name + '.exe' : name
  for (const directory of path.split(delimiter).filter(isAbsolute)) {
    const candidate = join(directory, filename)
    try {
      if (!statSync(candidate).isFile()) continue
      accessSync(candidate, constants.X_OK)
      return realpathSync(candidate)
    } catch { /* Continue searching the supplied PATH. */ }
  }
}

export function installedProviders(path: string) {
  return ['codex', 'claude', 'opencode', 'dsh'].flatMap(provider => {
    const executable = findExecutable(provider, path)
    return executable ? [{ provider, executable }] : []
  })
}

export function currentEndpoint(
  selected: EndpointSelection, actual: Endpoint | undefined,
  workspaces: readonly Workspace[], now: number,
) {
  if (!actual || selected.endpointId !== actual.endpointId || actual.state === 'exited' ||
      !Number.isSafeInteger(actual.expiresAt) || actual.expiresAt <= now) return undefined
  const identity = actual.identity
  if (!sameScope(selected.identity, identity) || selected.identity.provider !== identity.provider ||
      selected.identity.instanceId !== identity.instanceId || selected.identity.sessionId !== identity.sessionId ||
      selected.identity.activationId !== identity.activationId) return undefined
  const workspace = workspaces.find(({ scope }) => sameScope(scope, identity))
  if (!workspace) return undefined
  try {
    const cwd = realpathSync(actual.cwd)
    // A native route must report the bound worktree root, including for OpenCode.
    if (cwd !== workspace.root) return undefined
  } catch {
    return undefined
  }
  return actual
}

export function discover(options: {
  path: string
  workspaces: readonly Workspace[]
  history: readonly Informational[]
  processes: readonly Informational[]
  endpoints: readonly Endpoint[]
  now: number
}) {
  const { path, workspaces, history, processes, endpoints, now } = options
  const counts = new Map<string, number>()
  for (const { endpointId } of endpoints) counts.set(endpointId, (counts.get(endpointId) ?? 0) + 1)
  const addressable = endpoints.flatMap(endpoint => {
    const active = counts.get(endpoint.endpointId) === 1 && currentEndpoint(endpoint, endpoint, workspaces, now)
    if (!active || !active.effects.includes('delivery') || !active.capabilities.includes('context.receive')) return []
    const { endpointId, identity, state, version, cwd, expiresAt } = active
    return [{ endpointId, identity, state, version, cwd, expiresAt }]
  })
  const metadata = (items: readonly Informational[]) => items.flatMap(({ provider, sessionId, pid, cwd }) => {
    if (!cwd || !workspaces.some(({ root }) => root === cwd)) return []
    return [{ provider, sessionId, pid, cwd }]
  })
  return {
    installed: installedProviders(path),
    workspaces,
    history: metadata(history),
    processes: metadata(processes),
    addressable,
    nextAction: addressable.length ? 'select-endpoint' : 'open-session-in-workspace',
  }
}
