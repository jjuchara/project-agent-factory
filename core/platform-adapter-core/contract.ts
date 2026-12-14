import { sameScope } from '../runtime-core/protocol'
import type { Effect, ErrorCode, Scope } from '../runtime-core/protocol'
import type { Authority, createCatalog } from '../runtime-core/catalog'

export type SessionIdentity = Scope & {
  provider: string
  instanceId: string
  sessionId: string
  activationId: string
}

export type Session = {
  identity: SessionIdentity
  state: 'idle' | 'busy' | 'exited'
  effects: readonly Effect[]
  capabilities: readonly string[]
}

export type Receipt = {
  requestId: string
  stage: 'transport-acknowledged' | 'context-accepted' | 'job-completed'
}

export interface PlatformAdapter {
  resolveSession(target: SessionIdentity): Promise<Session | undefined>
  deliver(target: SessionIdentity, requestId: string, input: unknown): Promise<Receipt>
}

export function checkTarget(
  target: SessionIdentity, current: Session | undefined, authority: Authority,
  effect: Effect, capability: string,
): ErrorCode | undefined {
  const actual = current?.identity
  if (!current || !actual || !sameScope(target, authority.scope) || !sameScope(target, actual) ||
      target.provider !== actual.provider || target.instanceId !== actual.instanceId ||
      target.sessionId !== actual.sessionId || target.activationId !== actual.activationId ||
      current.state === 'exited') return 'scope-mismatch'
  if (!authority.allowedEffects.includes(effect) || !current.effects.includes(effect)) return 'effect-denied'
  if (!authority.capabilities.includes(capability) || !current.capabilities.includes(capability)) {
    return 'capability-unavailable'
  }
}

export function nativeOperations(catalog: ReturnType<typeof createCatalog>, authority: Authority) {
  return catalog.list(authority).flatMap(({ route, id, scope, effects }) =>
    route ? [{ name: route.native, operation: id, scope, effects }] : [])
}
