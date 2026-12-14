import { createHash } from 'node:crypto'
import {
  lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, symlinkSync, unlinkSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { bindingFile, inspectBindingTarget, localRecord, migrationWorktrees, resolveBinding } from '../../core/runtime-core/binding'
import { publishFile } from '../../core/runtime-core/publish-file'
import { sameBundle, type BundlePin } from '../../core/runtime-core/release'
import { previewArtifactStorage } from '../artifacts/storage'
import { planMigration } from './migration'
import { occupied } from './preview'
import { assembleInstallation, canonicalDestination, ensureDirectories, within } from './transaction'
import { acquire } from './update'

const encode = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n')
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const legacy = '.projectAgents'
type Inventory = ReturnType<typeof planMigration>
type Tree = Extract<Inventory['worktrees'][number], { slug: string }>

function prepare(cwd: string, state: string, bundle: BundlePin) {
  const { planDigest: inventoryDigest, ...inventory } = planMigration(cwd, bundle)
  if (inventory.state === 'blocked') return { plan: { ...inventory, planDigest: inventoryDigest } }
  const trees = inventory.worktrees as Tree[]
  const [anchor] = trees
  const { root, slug, destination: kit } = anchor
  const bindings = canonicalDestination(resolve(state))
  if (trees.some(tree => within(tree.root, bindings) || within(bindings, tree.root) ||
      within(tree.root, bundle.root) || tree.routes.length !== anchor.routes.length)) {
    throw new Error('Incompatible worktree, bundle or binding location')
  }
  const { commonDir } = inspectBindingTarget(root)
  const projectId = 'migrated-' + hash(encode([commonDir ?? root, slug])).slice(0, 32)
  const binding = localRecord(root, commonDir, projectId, {})
  const project = {
    schemaVersion: 1, projectId, slug, mode: 'standalone' as const,
    services: ['agents', 'context', ...(anchor.routes.length ? ['test'] : []),
      ...(anchor.routes.length > 6 ? ['test.execution'] : [])],
    paths: { kit, legacy },
  }
  const source = anchor.files.find(file => file.path === legacy + '/project-profile.json')!
  const bytes = checked(join(root, source.path), source.sha256!)
  const artifacts = previewArtifactStorage({ scope: binding.scope, anchor: root, artifactStorage: {} })
  const install = assembleInstallation({
    project, binding, artifacts, preflight: { root }, paths: { kit: join(root, kit), marker: join(root, bindingFile) },
    analysis: { proposal: { blueprint: JSON.parse(bytes.toString()) }, sourceSha256: source.sha256 },
    blueprintDigest: source.sha256!, jobLimit: null, conflicts: artifacts.state === 'available' ? [] : ['storage'],
    activation: anchor.registrations.filter(item => item.expected).map(({ provider }) => ({ provider })),
  }, bindings, bundle)
  const receipt = {
    schemaVersion: 1, state: 'awaiting-user', planDigest: install.planDigest, scope: binding.scope,
    release: install.manifest.release, bundleRoot: bundle.root, files: install.manifest.files, activation: install.activation,
  }
  const files = [...install.files, { base: bindings, path: install.receiptPath, content: encode(receipt) }]
  const additions = files.map(({ path, base, content }) => ({ path, base, sha256: hash(content) }))
  const conflicts = additions.filter(({ path, base }) =>
    (base === root || (occupied(bindings) && ensureDirectories(base, path, false))) && occupied(path))
  const detail = {
    ...inventory, state: conflicts.length ? 'blocked' : 'awaiting-approval',
    conflicts: conflicts.map(({ path }) => 'occupied:' + path),
    deployment: { project, bindings, additions, alias: { from: legacy, to: kit },
      registrations: 'retain-existing', scope: binding.scope, key: binding.key },
  }
  return { plan: { ...detail, planDigest: hash(encode(detail)) }, files }
}

export function migrationPreview(cwd: string, state: string, bundle?: BundlePin) {
  return bundle ? prepare(cwd, state, bundle).plan : planMigration(cwd)
}

type Detail = Extract<ReturnType<typeof prepare>['plan'], { deployment: unknown }>

function checked(path: string, sha256: string) {
  if (!lstatSync(path).isFile() || realpathSync(path) !== path) throw new Error('Unsafe migration file')
  const bytes = readFileSync(path)
  if (hash(bytes) !== sha256) throw new Error('Migration file changed')
  return bytes
}

function verifyAlias(root: string, destination: string) {
  const alias = join(root, legacy)
  const target = join(root, destination)
  if (!lstatSync(alias).isSymbolicLink() || !lstatSync(target).isDirectory() ||
      realpathSync(alias) !== target || realpathSync(target) !== target) throw new Error('Alias changed')
}

function verify(plan: Detail) {
  for (const tree of plan.worktrees as Tree[]) {
    verifyAlias(tree.root, tree.destination)
    for (const file of tree.files) {
      if (file.sha256 && file.path.startsWith(legacy + '/')) {
        const path = join(tree.root, file.target)
        checked(path, file.sha256)
        if ((lstatSync(path).mode & 0o777) !== file.mode) throw new Error('Permission drift')
      }
    }
  }
  for (const file of plan.deployment.additions) checked(file.path, file.sha256)
  const binding = resolveBinding(plan.worktrees[0].root, plan.deployment.bindings)
  if (binding?.key !== plan.deployment.key || !binding.runtime || !sameBundle(binding.runtime, plan.runtime.target!)) {
    throw new Error('Invalid migration binding')
  }
}

// Only the digest approved by the operator can select a journal. Never remove
// a migrated directory recursively: user edits stay in the original tree.
function restore(plan: Detail) {
  const trees = plan.worktrees as Tree[]
  for (const { root, destination } of trees) {
    if (occupied(join(root, destination))) {
      if (!lstatSync(join(root, destination)).isDirectory()) throw new Error('Unsafe rollback target')
      if (occupied(join(root, legacy))) verifyAlias(root, destination)
    } else if (!lstatSync(join(root, legacy)).isDirectory()) throw new Error('Missing legacy kit')
  }
  const created = plan.deployment.additions.filter(file => occupied(file.path))
  for (const file of created) checked(file.path, file.sha256)
  for (const file of created.reverse()) {
    checked(file.path, file.sha256)
    unlinkSync(file.path)
  }
  for (const { root, destination } of [...trees].reverse()) {
    const target = join(root, destination)
    if (!occupied(target)) continue
    if (root === trees[0].root) {
      for (const dir of ['runtime/workflows', 'runtime']) {
        const path = join(target, dir)
        if (occupied(path) && lstatSync(path).isDirectory() && realpathSync(path) === path) {
          try { rmdirSync(path) } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error
          }
        }
      }
    }
    const alias = join(root, legacy)
    if (occupied(alias)) {
      verifyAlias(root, destination)
      unlinkSync(alias)
    }
    renameSync(target, alias)
  }
}

export function migrate(cwd: string, state: string, bundle: BundlePin | undefined, action: string, approved: string) {
  if (!bundle || !/^[0-9a-f]{64}$/.test(approved)) throw new Error('Verified migration approval required')
  const bindings = canonicalDestination(resolve(state))
  const roots = migrationWorktrees(cwd)
  if (roots[0].root !== realpathSync(cwd) || roots.some(tree => !tree.available)) throw new Error('Expected project anchor')
  const folder = join(bindings, 'installs')
  const journal = join(folder, approved + '.migration.json')
  const done = journal + '.complete'
  const exists = occupied(bindings) && ensureDirectories(bindings, journal, false) && occupied(journal)
  let plan: Detail
  if (exists) {
    if (!lstatSync(journal).isFile()) throw new Error('Unsafe journal')
    const { planDigest, ...detail } = JSON.parse(readFileSync(journal, 'utf8'))
    if (planDigest !== approved || hash(encode(detail)) !== approved || detail.deployment.bindings !== bindings ||
        !sameBundle(detail.runtime.target, bundle) ||
        JSON.stringify(detail.worktrees.map((tree: Tree) => tree.root)) !== JSON.stringify(roots.map(tree => tree.root))) {
      throw new Error('Journal scope changed')
    }
    // A journal is evidence, never authority to delete arbitrary paths.
    const { project, key, additions } = detail.deployment
    const anchor = roots[0].root
    const kit = project.slug + '-helm'
    const expected = new Set([
      join(anchor, bindingFile), join(bindings, key + '.json'), join(folder, key + '.receipt.json'),
      ...['approved-blueprint.json', 'installation-profile.json', 'helm.lock.json', 'runtime/README.md',
        'runtime/workflows/help.md', 'runtime/workflows/status.md'].map(file => join(anchor, kit, file)),
    ])
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(project.slug) ||
        key !== localRecord(anchor, inspectBindingTarget(anchor).commonDir, project.projectId).key ||
        detail.worktrees.some((tree: Tree) => tree.destination !== kit) ||
        additions.some((file: { path: string }) => !expected.delete(file.path)) || expected.size) {
      throw new Error('Invalid migration destinations')
    }
    plan = { ...detail, planDigest }
  } else {
    if (action !== 'apply') throw new Error('Missing migration journal')
    const preview = prepare(cwd, bindings, bundle).plan
    if (!('deployment' in preview) || preview.state !== 'awaiting-approval' || preview.planDigest !== approved) {
      throw new Error('Migration plan changed')
    }
    plan = preview
    mkdirSync(bindings, { recursive: true, mode: 0o700 })
    if (realpathSync(bindings) !== bindings) throw new Error('Binding state moved')
    ensureDirectories(bindings, journal, true)
  }
  const release = acquire(join(folder, plan.deployment.key + '.busy'))
  try {
    if (exists) {
      if (action === 'rollback') {
        if (occupied(join(folder, plan.deployment.key + '.update.json'))) throw new Error('Recover update first')
        restore(plan)
        if (occupied(done)) unlinkSync(done)
        unlinkSync(journal)
        return { state: 'restored', planDigest: approved }
      }
      if (!occupied(done)) throw new Error('Roll back the interrupted migration')
      verify(plan)
      return { state: 'current', planDigest: approved }
    }
    const fresh = prepare(cwd, bindings, bundle)
    if (fresh.plan.planDigest !== approved || !fresh.files) throw new Error('Migration drift')
    const trees = plan.worktrees as Tree[]
    for (const [index, tree] of trees.entries()) {
      for (const file of tree.files) {
        if (!file.sha256) continue
        const backup = join(folder, approved + '.backup', String(index), file.path)
        ensureDirectories(bindings, backup, true)
        publishFile(backup, checked(join(tree.root, file.path), file.sha256))
      }
    }
    if (prepare(cwd, bindings, bundle).plan.planDigest !== approved) throw new Error('Migration inputs changed')
    if (publishFile(journal, encode(plan)).state !== 'created') throw new Error('Concurrent migration')
    for (const { root, destination } of trees) {
      const target = join(root, destination)
      const alias = join(root, legacy)
      if (occupied(target)) throw new Error('Target occupied')
      renameSync(alias, target)
      symlinkSync(process.platform === 'win32' ? target : destination, alias, process.platform === 'win32' ? 'junction' : 'dir')
    }
    for (const file of fresh.files) {
      ensureDirectories(file.base, file.path, true)
      if (publishFile(file.path, file.content).state !== 'created') throw new Error('Concurrent edit')
    }
    verify(plan)
    publishFile(done, encode({ approved }))
    return { state: 'migrated', planDigest: approved, backup: join(folder, approved + '.backup') }
  } finally { release() }
}
