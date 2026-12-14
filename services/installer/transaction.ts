import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { resolveBinding } from '../../core/runtime-core/binding'
import { matchesFile, publishFile } from '../../core/runtime-core/publish-file'
import type { BundlePin } from '../../core/runtime-core/release'
import { sameScope, validator } from '../../core/runtime-core/protocol'
import { describeArtifactDirectory } from '../artifacts/storage'
import { installPreviewInput, occupied, prepareInstallation } from './preview'

import { renderProjectKit } from './render'

const digestSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' }
const common = {
  settings: installPreviewInput,
  files: {
    type: 'array', minItems: 1, maxItems: 256,
    items: { type: 'object', additionalProperties: false, required: ['path', 'text'],
      properties: { path: { type: 'string', minLength: 1, maxLength: 240 }, text: { type: 'string' } } },
  },
}
export const installPlanInput = {
  type: 'object', additionalProperties: false, required: ['settings'], properties: common,
}
export const installApplyInput = {
  type: 'object', additionalProperties: false, required: ['settings', 'approvedPlanDigest'],
  properties: { ...common, approvedPlanDigest: digestSchema },
}
type PlanInput = { settings: unknown, files?: { path: string, text: string }[] }
const validPlan = validator.compile<PlanInput>(installPlanInput)
const validApply = validator.compile<PlanInput & { approvedPlanDigest: string }>(installApplyInput)
const maxBytes = 768 * 1024
const blueprintFile = 'approved-blueprint.json'
const profileFile = 'installation-profile.json'
const lockFile = 'helm.lock.json'

function hash(content: string | Buffer) {
  return createHash('sha256').update(content).digest('hex')
}

function json(value: unknown) {
  return Buffer.from(JSON.stringify(value, null, 2) + '\n')
}

export function canonicalDestination(path: string): string {
  if (occupied(path)) {
    if (!lstatSync(path).isDirectory()) throw new Error('Unsafe binding state directory')
    return realpathSync(path)
  }
  return join(canonicalDestination(dirname(path)), basename(path))
}

export function within(root: string, path: string) {
  const sub = relative(root, path)
  return !isAbsolute(sub) && sub !== '..' && !sub.startsWith('..' + sep)
}

function validateKitFiles(files: NonNullable<PlanInput['files']>) {
  const names = new Map<string, { path: string, file: boolean }>()
  let bytes = 0
  for (const { path, text } of [...files, { path: blueprintFile, text: '' }, { path: profileFile, text: '' }, { path: lockFile, text: '' }]) {
    const parts = path.split('/')
    let prefix = ''
    for (const [index, part] of parts.entries()) {
      if (!/^[a-z0-9_.-]+$/i.test(part) || part.endsWith('.') ||
          /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(part) || part.toLowerCase() === '.git' ||
          part.toLowerCase().startsWith('.pending-')) throw new Error('Unsafe generated path')
      prefix = prefix ? prefix + '/' + part : part
      const key = prefix.toLowerCase()
      const previous = names.get(key)
      const file = index === parts.length - 1
      if (previous && (previous.path !== prefix || previous.file || file)) {
        throw new Error('Conflicting generated path')
      }
      names.set(key, { path: prefix, file })
    }
    bytes += Buffer.byteLength(text)
    if (bytes > maxBytes) throw new Error('Generated file plan exceeds size limit')
  }
}

export function ensureDirectories(base: string, path: string, create: boolean) {
  const parts = relative(base, dirname(path)).split(sep).filter(Boolean)
  let current = base
  for (const part of parts) {
    current = join(current, part)
    if (create) {
      try { mkdirSync(current, { mode: 0o700 }) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    if (!occupied(current)) return false
    if (!lstatSync(current).isDirectory()) throw new Error('Unsafe installation directory')
  }
  return true
}

function transaction(cwd: string, path: string, state: string, input: PlanInput, bundle?: BundlePin) {
  const prepared = prepareInstallation(cwd, path, input.settings)
  if (bundle && input.files) throw new Error('The verified bundle supplies the renderer')
  if (!bundle && !input.files) throw new Error('Run the verified HeLm launcher to render project files')
  return assembleInstallation(prepared, state, bundle, input.files)
}

type Prepared = ReturnType<typeof prepareInstallation>
type Installation = Pick<Prepared, 'project' | 'binding' | 'artifacts' | 'paths' | 'conflicts' | 'jobLimit' | 'blueprintDigest'> & {
  preflight: { root: string }, activation: { provider: string }[], analysis: unknown,
}
export function assembleInstallation(prepared: Installation, state: string, bundle?: BundlePin, filesOverride?: PlanInput['files']) {
  const rendered = filesOverride ?? renderProjectKit(prepared.project)
  validateKitFiles(rendered)
  if (prepared.conflicts.length) throw new Error('Artifact storage is unavailable')
  const root = prepared.preflight.root
  const bindings = canonicalDestination(resolve(state))
  if (within(root, bindings) || within(bindings, root)) throw new Error('Binding state must be separate from the project')
  const planDir = join(bindings, 'installs')
  const journal = join(planDir, prepared.binding.key + '.json')
  const receiptPath = join(planDir, prepared.binding.key + '.receipt.json')
  const activation = prepared.activation.map(({ provider }) => ({ provider, state: 'awaiting-approval' }))
  const profile = {
    schemaVersion: 1, projectId: prepared.project.projectId, jobLimit: prepared.jobLimit,
    providers: activation.map(({ provider }) => provider),
  }
  const blueprint = json(prepared.analysis)
  const release = bundle && { release: bundle.release, manifest: bundle.manifest }
  const lock = release && json({
    schemaVersion: 1, ...release, blueprintSha256: hash(blueprint),
    renderedFiles: Object.fromEntries(rendered.map(({ path, text }) => [path, hash(text)])),
  })
  const marker = lock ? {
    ...prepared.project, paths: { ...prepared.project.paths, lock: prepared.project.paths.kit + '/' + lockFile },
  } : prepared.project
  const localBinding = bundle && lock ? {
    ...prepared.binding.record, runtime: { ...bundle, projectLockSha256: hash(lock) },
  } : prepared.binding.record
  const kitFiles = [
    ...rendered.map(({ path, text }) => ({ path, content: Buffer.from(text) })),
    { path: blueprintFile, content: blueprint },
    ...(lock ? [{ path: lockFile, content: lock }] : []),
    { path: profileFile, content: json(profile) },
  ].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  const files = [
    ...kitFiles.map(({ path, content }) => ({ base: root, path: join(prepared.paths.kit, path), content })),
    { base: bindings, path: join(bindings, prepared.binding.key + '.json'), content: json(localBinding) },
    { base: root, path: prepared.paths.marker, content: json(marker) },
  ]
  const projectDirectory = describeArtifactDirectory(root)
  const manifest = {
    schemaVersion: 1, projectDirectory, scope: prepared.binding.scope, artifactStorage: prepared.artifacts,
    blueprintDigest: prepared.blueprintDigest, release, bundleRoot: bundle?.root, activation, journal, receiptPath,
    files: files.map(({ path, content }) => ({ path, sha256: hash(content), bytes: content.length })),
  }
  const planDigest = hash(json(manifest))
  return { prepared, root, bindings, journal, receiptPath, activation, files, manifest, planDigest }
}

export function planInstallation(cwd: string, path: string, state: string, input: unknown, bundle?: BundlePin) {
  if (!validPlan(input)) throw new Error('Invalid file plan input')
  const plan = transaction(cwd, path, state, input, bundle)
  if (occupied(plan.prepared.paths.marker) || occupied(plan.prepared.paths.kit) ||
      occupied(plan.journal) || occupied(plan.receiptPath) ||
      plan.files.some(file => occupied(file.path))) throw new Error('Installation destination is occupied')
  ensureDirectories(plan.bindings, plan.journal, false)
  return { ...plan.manifest, planDigest: plan.planDigest }
}

export function applyInstallation(cwd: string, path: string, state: string, input: unknown, bundle?: BundlePin) {
  if (!validApply(input)) throw new Error('Explicit file plan approval is required')
  const plan = transaction(cwd, path, state, input, bundle)
  if (plan.planDigest !== input.approvedPlanDigest) throw new Error('Installation plan changed')
  const intent = json({ schemaVersion: 1, planDigest: plan.planDigest, manifest: plan.manifest })
  mkdirSync(plan.bindings, { recursive: true, mode: 0o700 })
  if (realpathSync(plan.bindings) !== plan.bindings) throw new Error('Binding state moved')
  ensureDirectories(plan.bindings, plan.journal, true)
  const resuming = occupied(plan.journal)
  if (!resuming && (occupied(plan.prepared.paths.kit) || occupied(plan.receiptPath))) {
    throw new Error('Installation destination is occupied')
  }
  if (resuming && !matchesFile(plan.journal, intent)) throw new Error('Another installation owns the journal')
  for (const file of plan.files) {
    if (!ensureDirectories(file.base, file.path, false) || !occupied(file.path)) continue
    if (!resuming || !matchesFile(file.path, file.content)) throw new Error('Installation file conflict: ' + file.path)
  }
  publishFile(plan.journal, intent)
  for (const file of plan.files) {
    ensureDirectories(file.base, file.path, true)
    publishFile(file.path, file.content)
  }
  const binding = resolveBinding(plan.root, plan.bindings)
  if (!binding || !sameScope(binding.scope, plan.prepared.binding.scope)) throw new Error('Installed binding could not be verified')
  const receipt = {
    schemaVersion: 1, state: 'awaiting-user', planDigest: plan.planDigest,
    scope: binding.scope, release: plan.manifest.release, bundleRoot: plan.manifest.bundleRoot, files: plan.manifest.files, activation: plan.activation,
  }
  publishFile(plan.receiptPath, json(receipt))
  return { ...receipt, receiptPath: plan.receiptPath }
}
