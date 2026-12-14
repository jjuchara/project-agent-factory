import { createHash } from 'node:crypto'
import { sameScope, validator } from '../../core/runtime-core/protocol'
import type { Scope } from '../../core/runtime-core/protocol'

const maxBytes = 128 * 1024
const maxTTL = 7 * 24 * 60 * 60 * 1000
const text = { type: 'string', minLength: 1, maxLength: 8192 }
const shortText = { type: 'string', minLength: 1, maxLength: 256 }
const digest = { type: 'string', pattern: '^[a-f0-9]{64}$' }
const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$' }
const instant = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }
const scope = {
  type: 'object', required: ['projectId', 'workspaceId'], additionalProperties: false,
  properties: { projectId: id, workspaceId: id },
}
const statements = { type: 'array', maxItems: 32, items: text }

export const draftSchema = {
  type: 'object', additionalProperties: false,
  required: ['revision', 'createdAt', 'expiresAt', 'source', 'target', 'provenance', 'goal', 'evidence'],
  properties: {
    revision: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    parent: digest,
    createdAt: instant,
    expiresAt: instant,
    source: scope,
    target: scope,
    provenance: {
      type: 'object', additionalProperties: false, required: ['author', 'sourceId'],
      properties: { author: shortText, sourceId: id },
    },
    goal: text,
    request: text,
    agreedScope: text,
    checkpoint: text,
    completed: statements,
    decisions: statements,
    remaining: statements,
    constraints: statements,
    historicalApprovals: statements,
    verification: statements,
    unknowns: statements,
    checkout: {
      type: 'object', additionalProperties: false, required: ['head', 'dirty'],
      properties: { head: shortText, branch: shortText, dirty: { type: 'boolean' } },
    },
    evidence: {
      type: 'array', maxItems: 48, items: {
        type: 'object', additionalProperties: false, required: ['kind', 'ref'],
        properties: { kind: { enum: ['workspace-file', 'reference'] }, ref: shortText, sha256: digest },
        if: { properties: { kind: { const: 'workspace-file' } } },
        then: { required: ['sha256'] },
        else: { not: { required: ['sha256'] } },
      },
    },
  },
}

type Evidence = { kind: 'workspace-file', ref: string, sha256: string } | { kind: 'reference', ref: string }
type Draft = {
  revision: number
  parent?: string
  createdAt: number
  expiresAt: number
  source: Scope
  target: Scope
  evidence: Evidence[]
}
export type ContextPackage = { schemaVersion: 1, id: string, draft: Draft }
export type Fingerprint = (relativePath: string) => string | undefined
export const packageSchema = {
  type: 'object', additionalProperties: false, required: ['schemaVersion', 'id', 'draft'],
  properties: { schemaVersion: { const: 1 }, id: digest, draft: draftSchema },
}
const validDraft = validator.compile<Draft>(draftSchema)
const validPackage = validator.compile<ContextPackage>(packageSchema)
type Issue = 'schema' | 'size' | 'scope' | 'revision' | 'expired' | 'fingerprint' | 'reference' | 'secret' | 'drift'

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}'
  }
  return JSON.stringify(value)
}

function packageId(draft: Draft) {
  return createHash('sha256').update(canonical({ schemaVersion: 1, draft })).digest('hex')
}

function safeFileReference(ref: string) {
  return !/[:\\\x00-\x1f]/.test(ref) && ref.split('/').every(segment =>
    segment && !['.', '..'].includes(segment) && !/^(\.git$|\.env(?:\.|$)|\.ssh$|\.npmrc$|\.netrc$|credentials(?:\.|$))/i.test(segment))
}

function safeExternalReference(ref: string) {
  try {
    const url = new URL(ref)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !/\s/.test(ref)
  } catch {
    return false
  }
}

function validate(value: unknown, source: Scope, target: Scope, now: number, fingerprint?: Fingerprint,
  previous?: ContextPackage): { valid: true, package: ContextPackage } | { valid: false, issue: Issue } {
  if (!validPackage(value)) return { valid: false, issue: 'schema' }
  const encoded = canonical(value)
  if (Buffer.byteLength(encoded) > maxBytes) return { valid: false, issue: 'size' }
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:sk-(?:proj-)?|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{20,}|\bBearer [A-Za-z0-9._~+/-]{20,}/i.test(encoded)) {
    return { valid: false, issue: 'secret' }
  }
  const { draft } = value
  if (!sameScope(source, draft.source) || !sameScope(target, draft.target) || source.projectId !== target.projectId) {
    return { valid: false, issue: 'scope' }
  }
  if (draft.createdAt > now || draft.expiresAt <= now ||
      draft.expiresAt - draft.createdAt > maxTTL) return { valid: false, issue: 'expired' }
  if ((draft.revision === 1) !== (draft.parent === undefined) ||
      (previous !== undefined && (!validPackage(previous) || previous.id !== packageId(previous.draft) ||
        draft.parent !== previous.id || draft.revision !== previous.draft.revision + 1 ||
        draft.createdAt < previous.draft.createdAt || !sameScope(source, previous.draft.source) ||
        !sameScope(target, previous.draft.target)))) return { valid: false, issue: 'revision' }
  if (value.id !== packageId(draft)) return { valid: false, issue: 'fingerprint' }
  for (const evidence of draft.evidence) {
    if (!(evidence.kind === 'reference' ? safeExternalReference(evidence.ref) : safeFileReference(evidence.ref))) {
      return { valid: false, issue: 'reference' }
    }
    if (evidence.kind === 'workspace-file' && fingerprint && fingerprint(evidence.ref) !== evidence.sha256) {
      return { valid: false, issue: 'drift' }
    }
  }
  // Return detached bytes so a caller cannot alter the checked draft by alias.
  return { valid: true, package: JSON.parse(encoded) }
}

export function validateContext(value: unknown, source: Scope, target: Scope, now: number, fingerprint?: Fingerprint) {
  return validate(value, source, target, now, fingerprint)
}

export function exportContext(draft: unknown, source: Scope, target: Scope, now: number,
  fingerprint: Fingerprint, previous?: ContextPackage) {
  if (!validDraft(draft)) return { valid: false, issue: 'schema' } as const
  if (draft.revision > 1 && !previous) return { valid: false, issue: 'revision' } as const
  return validate({ schemaVersion: 1, id: packageId(draft), draft }, source, target, now, fingerprint, previous)
}
