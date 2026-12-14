import Ajv from 'ajv/dist/2020.js'

export const protocolVersion = 1
export const schemaVersion = 1
export const effects = ['read', 'write', 'delivery', 'spawn'] as const
export type Effect = typeof effects[number]
export type Scope = { projectId: string, workspaceId: string }
export type Request = {
  protocolVersion: number
  schemaVersion: number
  requestId: string
  operation: string
  scope?: Scope
  input: unknown
}

const identifier = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' }
const version = { type: 'integer', minimum: 1 }
const versions = { protocolVersion: version, schemaVersion: version }
const scope = {
  type: 'object',
  additionalProperties: false,
  required: ['projectId', 'workspaceId'],
  properties: { projectId: identifier, workspaceId: identifier },
}
const responseProperties = {
  protocolVersion: { const: protocolVersion },
  schemaVersion: { const: schemaVersion },
  requestId: { anyOf: [identifier, { type: 'null' }] },
}

export const errorCodes = [
  'invalid-request', 'unsupported-version', 'unknown-operation', 'invalid-input',
  'scope-mismatch', 'effect-denied', 'capability-unavailable', 'operation-failed',
  'invalid-result', 'binding-invalid', 'runtime-pin-mismatch',
] as const
export type ErrorCode = typeof errorCodes[number]

export const requestSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['protocolVersion', 'schemaVersion', 'requestId', 'operation', 'input'],
  properties: { ...versions, requestId: identifier, operation: identifier, scope, input: {} },
}
export const responseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['protocolVersion', 'schemaVersion', 'requestId'],
  properties: {
    ...responseProperties,
    result: {},
    error: {
      type: 'object',
      additionalProperties: false,
      required: ['code'],
      properties: { code: { enum: errorCodes } },
    },
  },
  oneOf: [
    { required: ['result'], properties: { requestId: identifier } },
    { required: ['error'] },
  ],
}

export const validator = new Ajv({ strictRequired: false })
export const validRequest = validator.compile<Request>(requestSchema)
export const validResponse = validator.compile(responseSchema)
const validId = validator.compile<string>(identifier)

export function responseEnvelope(requestId: string | null) {
  return { protocolVersion, schemaVersion, requestId }
}

export function errorResponse(value: unknown, code: ErrorCode) {
  const id = (value as Partial<Request> | null)?.requestId
  return { ...responseEnvelope(validId(id) ? id : null), error: { code } }
}

export function sameScope(first: Scope | undefined, second: Scope | undefined) {
  return first !== undefined && second !== undefined &&
    first.projectId === second.projectId && first.workspaceId === second.workspaceId
}
