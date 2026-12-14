import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { bindingFile, resolveBinding } from '../../core/runtime-core/binding'
import { matchesFile, publishFile } from '../../core/runtime-core/publish-file'
import { sameBundle, type BundlePin } from '../../core/runtime-core/release'
import { occupied } from './preview'
import { renderProjectKit } from './render'
import { ensureDirectories } from './transaction'

type Binding = NonNullable<ReturnType<typeof resolveBinding>>
type Image = string[]
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const encode = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
const digest = (value: unknown) => hash(encode(value))

function read(path: string) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('Unsafe update input')
  const text = readFileSync(path, 'utf8')
  if (!matchesFile(path, Buffer.from(text))) throw new Error('Update input changed')
  return text
}

// Derive the entire write set locally. Neither the receipt nor the backup supplies paths.
function layout(binding: Binding, state: string) {
  const { anchor, project, key } = binding
  const kit = project.slug + '-helm'
  if (binding.root !== anchor || !binding.runtime || project.paths.kit !== kit ||
      project.paths.lock !== kit + '/helm.lock.json') throw new Error('Expected a pinned project anchor')
  const bindings = realpathSync(state)
  const prefix = join(bindings, 'installs', key)
  const rendered = renderProjectKit(project)
  const paths = [
    ...rendered.map(file => join(anchor, kit, file.path)),
    join(anchor, kit, 'helm.lock.json'), prefix + '.receipt.json', join(bindings, key + '.json'),
  ]
  const fixed = [join(anchor, bindingFile), join(anchor, kit, 'approved-blueprint.json'),
    join(anchor, kit, 'installation-profile.json')]
  for (const path of [...fixed, ...paths]) {
    if (!ensureDirectories(paths.slice(-2).includes(path) ? bindings : anchor, path, false)) throw new Error('Missing update directory')
  }
  return { paths, fixed, rendered, prefix, journal: prefix + '.update.json', mutex: prefix + '.busy' }
}

type Layout = ReturnType<typeof layout>

function validate(binding: Binding, files: Layout, image: Image, fixed: Image) {
  const lock = JSON.parse(image.at(-3)!)
  const receipt = JSON.parse(image.at(-2)!)
  const record = JSON.parse(image.at(-1)!)
  const profile = JSON.parse(fixed[2])
  const pin = record.runtime
  if (lock.schemaVersion !== 1 || profile.schemaVersion !== 1 || record.schemaVersion !== 1 ||
      receipt.schemaVersion !== 1 || receipt.state !== 'awaiting-user' ||
      profile.projectId !== binding.project.projectId || record.projectId !== profile.projectId ||
      receipt.scope.projectId !== profile.projectId || record.root !== binding.anchor ||
      pin.projectLockSha256 !== hash(image.at(-3)!) || pin.manifest !== lock.manifest ||
      pin.release !== lock.release || !sameBundle(pin, { ...receipt.release, root: receipt.bundleRoot }) ||
      lock.blueprintSha256 !== hash(fixed[1]) || Object.keys(lock.renderedFiles).length !== files.rendered.length ||
      files.rendered.some(({ path }, i) => lock.renderedFiles[path] !== hash(image[i]))) {
    throw new Error('Incompatible schema or modified installation')
  }
  const contents = [...image, ...fixed]
  const originals = new Map(receipt.files.map((entry: { path: string, sha256: string }) => [entry.path, entry.sha256]))
  for (const [i, path] of [...files.paths, ...files.fixed].entries()) {
    if (i === image.length - 2) continue // The receipt does not hash itself.
    if (originals.get(path) !== hash(contents[i])) throw new Error('Installation drift')
  }
  return { lock, receipt, record, pin }
}

function compatible(pin: BundlePin) {
  const data = read(join(pin.root, 'release.json'))
  const release = JSON.parse(data)
  if (hash(data) !== pin.manifest || release.release !== pin.release || release.schemaVersion !== 1 ||
      release.protocolVersion !== 1 || release.updateVersion !== 1) throw new Error('Separate migration required')
  return release.platform
}

function prepare(binding: Binding, files: Layout, target: BundlePin) {
  const fixed = files.fixed.map(read)
  const before = files.paths.map(read)
  const { lock, receipt, record, pin } = validate(binding, files, before, fixed)
  if (!sameBundle(pin, binding.runtime)) throw new Error('Binding changed')
  if (compatible(pin) !== compatible(target)) throw new Error('Incompatible platform')
  const release = { release: target.release, manifest: target.manifest }
  const nextLock = encode({ ...lock, ...release, renderedFiles: Object.fromEntries(
    files.rendered.map(file => [file.path, hash(file.text)])) })
  const nextRecord = encode({ ...record, runtime: { ...target, projectLockSha256: hash(nextLock) } })
  const after = [...files.rendered.map(file => file.text), nextLock, '', nextRecord]
  const updated = receipt.files.map((entry: { path: string }) => {
    const index = files.paths.indexOf(entry.path)
    if (index < 0) return entry
    return { ...entry, sha256: hash(after[index]), bytes: Buffer.byteLength(after[index]) }
  })
  after[after.length - 2] = encode({ ...receipt, release, bundleRoot: target.root, files: updated })
  validate(binding, files, after, fixed)
  const plan = {
    schemaVersion: 1, source: pin, target, fixed: fixed.map(hash),
    files: files.paths.map((path, i) => ({ path, before: hash(before[i]), after: hash(after[i]),
      action: before[i] === after[i] ? 'keep' : 'replace' })),
    downloadBytes: 0, activation: 'retain-provider-files', sessions: 'retain-pinned-bundles',
  }
  return { plan, planDigest: digest(plan), before, after }
}

type Snapshot = ReturnType<typeof prepare>

function load(files: Layout, approved: string): Snapshot {
  const snapshot: Snapshot = JSON.parse(read(files.prefix + '.' + approved + '.snapshot.json'))
  const { plan, before, after } = snapshot
  if (snapshot.planDigest !== approved || digest(plan) !== approved || plan.schemaVersion !== 1 ||
      plan.files.length !== files.paths.length || before.length !== files.paths.length ||
      after.length !== files.paths.length || files.paths.some((path, i) =>
        path !== plan.files[i].path || hash(before[i]) !== plan.files[i].before || hash(after[i]) !== plan.files[i].after)) {
    throw new Error('Invalid update snapshot')
  }
  return snapshot
}

// An abandoned writer must not strand an interrupted transaction. Serialize
// contenders for the same dead owner with a token-specific claim.
export function acquire(path: string) {
  const owner = Buffer.from(encode({ pid: process.pid, token: randomUUID() }))
  if (occupied(path)) {
    const previous = read(path)
    const { pid, token } = JSON.parse(previous)
    if (!Number.isSafeInteger(pid) || pid <= 0 || !/^[a-f0-9-]{36}$/.test(token)) throw new Error('Invalid owner')
    try {
      process.kill(pid, 0)
      throw new Error('Update busy')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
    const claim = path + '.' + token
    publishFile(claim, owner)
    try {
      if (read(path) !== previous) throw new Error('Owner changed')
      unlinkSync(path)
    } finally {
      unlinkSync(claim)
    }
  }
  if (publishFile(path, owner).state !== 'created') throw new Error('Update busy')
  return () => { if (matchesFile(path, owner)) unlinkSync(path) }
}

function switchGeneration(binding: Binding, files: Layout, snapshot: Snapshot, restore: boolean) {
  const { plan, planDigest, before, after } = snapshot
  const from = restore ? after : before
  const to = restore ? before : after
  const fixed = files.fixed.map(read)
  if (digest(fixed.map(hash)) !== digest(plan.fixed)) throw new Error('Project inputs changed')
  validate(binding, files, from, fixed)
  validate(binding, files, to, fixed)
  const current = files.paths.map(read)
  if (current.some((text, i) => text !== from[i] && text !== to[i])) throw new Error('Foreign edit')
  // The machine binding is the last entry and is the activation pointer.
  for (const [i, path] of files.paths.entries()) {
    if (current[i] === to[i]) continue
    const stage = join(dirname(path), '.pending-' + randomUUID())
    publishFile(stage, Buffer.from(to[i]))
    try {
      if (!matchesFile(path, Buffer.from(from[i])) || !matchesFile(stage, Buffer.from(to[i]))) {
        throw new Error('Update precondition changed')
      }
      if (i === to.length - 1 && (files.paths.slice(0, i).some((p, j) => read(p) !== to[j]) ||
          files.fixed.some((p, j) => read(p) !== fixed[j]))) throw new Error('Staging verification failed')
      renameSync(stage, path)
    } finally {
      if (occupied(stage)) unlinkSync(stage)
    }
  }
  if (files.paths.some((path, i) => read(path) !== to[i])) throw new Error('Generation verification failed')
  const state = restore ? 'restored' : 'updated'
  const result = { state, planDigest, runtime: JSON.parse(to.at(-1)!).runtime }
  publishFile(files.prefix + '.' + planDigest + '.' + state + '.json', Buffer.from(encode(result)))
  unlinkSync(files.journal)
  return result
}

export const updateReads = ['check', 'plan', 'verify']
export const updateWrites = ['apply', 'recover', 'rollback']

export function updateProject(binding: Binding, state: string, target: BundlePin | undefined, action: string,
  approved?: string) {
  if (!target) throw new Error('Expected a verified launcher')
  const files = layout(binding, state)
  if (updateReads.includes(action)) {
    if (occupied(files.journal)) {
      if (action !== 'check') throw new Error('Recovery required')
      return { state: 'recovery-required', planDigest: read(files.journal).trim() }
    }
    const { plan, planDigest } = prepare(binding, files, target)
    const current = plan.files.every(file => file.action === 'keep')
    if (action === 'verify' && !current) throw new Error('Target is not active')
    return { ...plan, planDigest, state: current ? 'current' : 'available' }
  }
  if (!approved || !/^[0-9a-f]{64}$/.test(approved) || !updateWrites.includes(action)) {
    throw new Error('Explicit update approval required')
  }
  const release = acquire(files.mutex)
  try {
    const active = resolveBinding(binding.anchor, state)
    if (!active || active.key !== binding.key || digest(active.project) !== digest(binding.project) ||
        digest(active.runtime) !== digest(binding.runtime)) throw new Error('Binding changed')
    const pending = occupied(files.journal)
    if (pending && (action !== 'recover' || read(files.journal) !== approved)) throw new Error('Recovery required')
    if (!pending && action === 'recover') throw new Error('No interrupted update')
    if (action === 'apply') {
      const snapshot = prepare(binding, files, target)
      if (snapshot.planDigest !== approved) {
        if (!sameBundle(target, binding.runtime) || !occupied(files.prefix + '.' + approved + '.updated.json') ||
            digest(load(files, approved).after) !== digest(snapshot.before)) throw new Error('Plan changed')
        return { state: 'current', planDigest: approved }
      }
      if (digest(snapshot.before) === digest(snapshot.after)) return { state: 'current', planDigest: approved }
      publishFile(files.prefix + '.' + approved + '.snapshot.json', Buffer.from(encode(snapshot)))
    }
    const snapshot = load(files, approved)
    const expected = action === 'apply' ? snapshot.plan.target : snapshot.plan.source
    compatible(target)
    if (!sameBundle(expected, target)) throw new Error('Wrong update launcher')
    if (action === 'rollback' && (digest(files.paths.map(read)) !== digest(snapshot.after) ||
        !occupied(files.prefix + '.' + approved + '.updated.json'))) throw new Error('Rollback drift')
    if (!pending) {
      if (digest(files.fixed.map(read).map(hash)) !== digest(snapshot.plan.fixed)) throw new Error('Inputs changed')
      publishFile(files.journal, Buffer.from(approved))
    }
    return switchGeneration(binding, files, snapshot, action !== 'apply')
  } finally {
    release()
  }
}
