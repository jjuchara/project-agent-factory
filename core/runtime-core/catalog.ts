import type { AnySchema, ValidateFunction } from 'ajv'
import {
  effects, errorResponse, protocolVersion, responseEnvelope, sameScope, schemaVersion,
  validator, validRequest,
} from './protocol'
import type { Effect, Request, Scope } from './protocol'

export type Authority = {
  scope?: Scope
  allowedEffects: readonly Effect[]
  capabilities: readonly string[]
}

type Operation = {
  id: string
  scope: 'global' | 'project'
  effects: readonly Effect[]
  capability?: string
  route?: { cli?: readonly string[], native: string }
  input: AnySchema
  result: AnySchema
  run: (input: unknown, authority: Authority) => unknown
}

export function createCatalog(operations: readonly Operation[]) {
  const entries = new Map<string, {
    descriptor: Omit<Operation, 'input' | 'result' | 'run'>
    accepts: ValidateFunction
    produces: ValidateFunction
    run: Operation['run']
  }>()
  for (const operation of operations) {
    const { id, scope, effects: declared, capability, route, input, result, run } = operation
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id) || entries.has(id) ||
        !['global', 'project'].includes(scope) ||
        !declared.length || new Set(declared).size !== declared.length ||
        declared.some(effect => !effects.includes(effect))) {
      throw new Error('Invalid operation declaration: ' + id)
    }
    const descriptor = Object.freeze({
      id, scope, effects: Object.freeze([...declared]), capability,
      ...(route && { route: Object.freeze({ cli: route.cli && Object.freeze([...route.cli]), native: route.native }) }),
    })
    entries.set(id, { descriptor, accepts: validator.compile(input), produces: validator.compile(result), run })
  }

  function allowed(descriptor: Omit<Operation, 'input' | 'result' | 'run'>, authority: Authority) {
    return descriptor.effects.every(effect => authority.allowedEffects.includes(effect)) &&
      (!descriptor.capability || authority.capabilities.includes(descriptor.capability))
  }

  return {
    list(authority: Authority) {
      return Array.from(entries.values(), ({ descriptor }) => descriptor).filter(descriptor =>
        (descriptor.scope === 'global' || authority.scope) && allowed(descriptor, authority))
    },

    async dispatch(value: unknown, authority: Authority) {
      if (!validRequest(value)) return errorResponse(value, 'invalid-request')
      const request: Request = value
      const fail = (code: Parameters<typeof errorResponse>[1]) => errorResponse(request, code)
      if (request.protocolVersion !== protocolVersion || request.schemaVersion !== schemaVersion) {
        return fail('unsupported-version')
      }
      const entry = entries.get(request.operation)
      if (!entry) return fail('unknown-operation')
      const { descriptor, accepts, produces, run } = entry
      if (descriptor.scope === 'project' ? !sameScope(request.scope, authority.scope) : request.scope !== undefined) {
        return fail('scope-mismatch')
      }
      if (!descriptor.effects.every(effect => authority.allowedEffects.includes(effect))) {
        return fail('effect-denied')
      }
      if (!allowed(descriptor, authority)) return fail('capability-unavailable')
      if (!accepts(request.input)) return fail('invalid-input')
      try {
        const serialized = JSON.stringify(await run(request.input, authority))
        if (serialized === undefined) return fail('invalid-result')
        const result: unknown = JSON.parse(serialized)
        if (!produces(result)) return fail('invalid-result')
        return { ...responseEnvelope(request.requestId), result }
      } catch {
        return fail('operation-failed')
      }
    },
  }
}
