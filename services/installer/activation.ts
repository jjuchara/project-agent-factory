import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { resolveBinding } from '../../core/runtime-core/binding'
import { matchesFile, publishFile } from '../../core/runtime-core/publish-file'
import { validator } from '../../core/runtime-core/protocol'
import { describeArtifactDirectory } from '../artifacts/storage'
import { occupied } from './preview'
import { acquire } from './update'
import { ensureDirectories } from './transaction'
import { dshActivationFiles } from './dsh-activation'
import { opencodeActivationFiles } from './opencode-activation'

export const activationProviders = ['codex', 'claude', 'opencode', 'dsh'] as const
type Provider = typeof activationProviders[number]
const directories = { codex: '.agents', claude: '.claude', opencode: '.opencode', dsh: '.dsh' }

type Binding = NonNullable<ReturnType<typeof resolveBinding>>

export const activationInput = {
  type: 'object', additionalProperties: false, required: ['approvedPlanDigest'],
  properties: { approvedPlanDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
}
const validApproval = validator.compile<{ approvedPlanDigest: string }>(activationInput)
const validReceipt = validator.compile<{
  schemaVersion: 1, planDigest: string, scope: { projectId: string }, activation: { provider: string }[],
  release: { release: string, manifest: string },
}>({
  type: 'object', required: ['schemaVersion', 'planDigest', 'scope', 'release', 'activation', 'state'],
  properties: {
    schemaVersion: { const: 1 }, state: { const: 'awaiting-user' },
    planDigest: activationInput.properties.approvedPlanDigest,
    scope: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string' } } },
    release: { type: 'object', required: ['release', 'manifest'], properties: {
      release: { type: 'string' }, manifest: activationInput.properties.approvedPlanDigest,
    } },
    activation: { type: 'array', items: {
      type: 'object', required: ['provider'], properties: { provider: { type: 'string' } },
    } },
  },
})

function hash(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value, null, 2) + '\n')
}

function activationPlan(binding: Binding, state: string, provider: Provider) {
  if (!binding.runtime) throw new Error('Provider activation requires a pinned HeLm installation')
  const bindings = realpathSync(state)
  const installDirectory = join(bindings, 'installs')
  const installReceiptPath = join(installDirectory, binding.key + '.receipt.json')
  if (!ensureDirectories(bindings, installReceiptPath, false) || !lstatSync(installReceiptPath).isFile()) {
    throw new Error('Installation receipt is unavailable')
  }
  const installReceipt: unknown = JSON.parse(readFileSync(installReceiptPath, 'utf8'))
  if (!validReceipt(installReceipt) || installReceipt.scope.projectId !== binding.scope.projectId ||
      installReceipt.release.release !== binding.runtime.release || installReceipt.release.manifest !== binding.runtime.manifest ||
      !installReceipt.activation.some(entry => entry.provider === provider)) {
    throw new Error('Provider was not selected for this installation')
  }
  const slug = binding.project.slug
  if (slug.length > 57 || slug === 'helm-project') throw new Error('Project slug conflicts with native skill names')
  const workflows = [
    { suffix: 'help', command: 'help', description: 'List the HeLm operations available in this project and worktree.' },
    { suffix: 'status', command: 'project status', description: 'Report HeLm project, worktree and artifact status.' },
  ]
  const definitions = workflows.map(({ suffix, command, description }) => ({
    name: slug + '-' + suffix, description,
    body: [
      'Use the HeLm launcher selected for this installation in the current worktree.',
      'Run it with `' + command + '` and report the resulting project-scoped JSON.',
      'If the pinned launcher is unavailable, ask the user for its location.',
      '',
    ].join('\n'),
  }))
  const openCode = provider === 'opencode' ? opencodeActivationFiles(binding.root, slug, definitions) : undefined
  const dsh = provider === 'dsh' ? dshActivationFiles(binding.root, bindings, slug, binding.scope.workspaceId, definitions) : undefined
  const files = definitions.map(({ name, description, body }) => ({
    name,
    base: binding.root,
    path: provider === 'opencode' ? join(binding.root, '.opencode', 'helm-' + slug, name, 'SKILL.md') :
      provider === 'dsh' ? join(binding.root, '.dsh', slug + '-helm', name, 'SKILL.md') :
        join(binding.root, directories[provider], 'skills', name, 'SKILL.md'),
    content: Buffer.from(['---', 'name: ' + name, 'description: ' + description, '---', '', body].join('\n')),
  }))
  if (openCode) files.push(...openCode.files.map(file => ({ ...file, base: binding.root })))
  if (dsh) files.push(...dsh.files)
  const plan = {
    schemaVersion: 1,
    provider,
    scope: binding.scope,
    workspace: describeArtifactDirectory(binding.root),
    installPlanDigest: installReceipt.planDigest,
    release: { release: binding.runtime.release, manifest: binding.runtime.manifest },
    ...(dsh && { launchArguments: dsh.launchArguments }),
    files: files.map(({ name, path, content }) => ({ name, path, sha256: hash(content) })),
    receiptPath: join(installDirectory, binding.key + '.' + provider + '-' + binding.scope.workspaceId + '.' + binding.runtime.manifest + '.json'),
  }
  const planDigest = hash(encode(plan))
  const conflicts = files.filter(({ base, path, content }) =>
    ensureDirectories(base, path, false) && occupied(path) && !matchesFile(path, content))
    .map(({ path }) => path)
  for (const path of openCode?.blockers ?? []) {
    if (ensureDirectories(binding.root, path, false) && occupied(path)) conflicts.push(path)
  }
  return { plan, planDigest, files, conflicts }
}

export function previewActivation(binding: Binding, state: string, provider: Provider) {
  const { plan, planDigest, conflicts } = activationPlan(binding, state, provider)
  return { ...plan, planDigest, conflicts }
}

// An equal pre-existing file is usable but never becomes ours to uninstall.
// Retain identity separately from the public, repeatable activation receipt.
function ownership(receiptPath: string, file: { path: string, content: Buffer }) {
  const stat = lstatSync(file.path, { bigint: true })
  if (!stat.isFile() || !matchesFile(file.path, file.content)) throw new Error('Activation file changed')
  const data = encode({ path: file.path, sha256: hash(file.content),
    identity: [stat.dev, stat.ino, stat.birthtimeNs].map(String) })
  return { path: join(dirname(receiptPath), hash(data) + '.owner.json'), data }
}

function exclusive<T>(binding: Binding, state: string, operation: () => T) {
  const base = realpathSync(state)
  const path = join(base, 'installs', binding.key + '.busy')
  if (!ensureDirectories(base, path, false)) throw new Error('Missing install state')
  const release = acquire(path)
  try { return operation() } finally { release() }
}

export function activateProvider(binding: Binding, state: string, provider: Provider, approval: unknown) {
  return exclusive(binding, state, () => activate(binding, state, provider, approval))
}

function activate(binding: Binding, state: string, provider: Provider, approval: unknown) {
  if (!validApproval(approval)) throw new Error('Explicit provider activation approval is required')
  const { plan, planDigest, files, conflicts } = activationPlan(binding, state, provider)
  if (planDigest !== approval.approvedPlanDigest || conflicts.length) throw new Error('Provider activation plan changed or conflicts')
  const receipt = { ...plan, planDigest, state: 'awaiting-verification' }
  if (occupied(plan.receiptPath) && !matchesFile(plan.receiptPath, encode(receipt))) {
    throw new Error('Existing provider activation receipt conflicts')
  }
  for (const { path, content, base } of files) {
    ensureDirectories(base, path, true)
    if (publishFile(path, content).state === 'created') {
      const proof = ownership(plan.receiptPath, { path, content })
      publishFile(proof.path, proof.data)
    }
  }
  publishFile(plan.receiptPath, encode(receipt))
  return receipt
}

export function previewRemoval(binding: Binding, state: string, provider: Provider) {
  const { plan, planDigest, conflicts, files } = activationPlan(binding, state, provider)
  const receipt = encode({ ...plan, planDigest, state: 'awaiting-verification' })
  const registered = occupied(plan.receiptPath)
  if (registered && !matchesFile(plan.receiptPath, receipt)) conflicts.push(plan.receiptPath)
  const removals = []
  for (const file of [...files].reverse()) {
    if (conflicts.includes(file.path) || !occupied(file.path)) continue
    const proof = ownership(plan.receiptPath, file)
    if (!registered || !occupied(proof.path) || !matchesFile(proof.path, proof.data)) {
      conflicts.push(file.path)
      continue
    }
    removals.push({ path: file.path, sha256: hash(file.content), proof: proof.path })
  }
  const detail = { schemaVersion: 1, action: 'deactivate', provider, scope: binding.scope, activationDigest: planDigest,
    registered, receiptPath: plan.receiptPath, files: removals, conflicts, runtime: 'retain', data: 'retain' }
  return { ...detail, planDigest: hash(encode(detail)) }
}

export function deactivateProvider(binding: Binding, state: string, provider: Provider, approval: unknown) {
  if (!validApproval(approval)) throw new Error('Removal approval required')
  return exclusive(binding, state, () => {
    const removal = previewRemoval(binding, state, provider)
    if (removal.planDigest !== approval.approvedPlanDigest || removal.conflicts.length) {
      throw new Error('Removal plan changed or conflicts')
    }
    const { plan, planDigest, files } = activationPlan(binding, state, provider)
    for (const entry of removal.files) {
      const file = files.find(item => item.path === entry.path)!
      ensureDirectories(file.base, file.path, false)
      const proof = ownership(plan.receiptPath, file)
      if (proof.path !== entry.proof || !matchesFile(proof.path, proof.data)) throw new Error('Ownership changed')
      unlinkSync(file.path)
      unlinkSync(proof.path)
    }
    if (removal.registered) {
      if (!matchesFile(plan.receiptPath, encode({ ...plan, planDigest, state: 'awaiting-verification' }))) {
        throw new Error('Receipt changed')
      }
      unlinkSync(plan.receiptPath)
    }
    return { state: 'deactivated', provider, planDigest: removal.planDigest, removed: removal.files.length }
  })
}
