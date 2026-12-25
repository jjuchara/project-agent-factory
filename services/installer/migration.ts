import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import Ajv from 'ajv/dist/2020.js'
import stateSchema from '../../assets/generation-state.schema.json'
import { bindingFile, migrationWorktrees } from '../../core/runtime-core/binding'
import type { BundlePin } from '../../core/runtime-core/release'
import { specificationRoutes } from '../test/specification/index.mjs'
import { executionRoutes } from '../test/execution/execution.mjs'

type Entry = { path: string, ownership: 'managed' | 'seed', sha256: string }
type State = { schemaVersion: 1, projectSlug: string, factoryVersion: string, blueprintSha256: string, files: Entry[] }
const validateState = new Ajv({ formats: { 'date-time': value => Number.isFinite(Date.parse(value)) } })
  .compile<State>(stateSchema)
const kit = '.projectAgents'
const statePath = kit + '/generation-state.json'
const profilePath = kit + '/project-profile.json'
const catalogue = kit + '/workflows/catalog.json'
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const aliases = {
  'project-agent-factory-help': 'helm-project-help', 'project-agents-init': 'helm-project-init',
  'project-agents-update': 'helm-project-update', 'project-docs-prepare': 'helm-project-docs-prepare',
}

function safe(path: string) {
  return path.split('/').every(part => part && !/[\\:\x00-\x1f]/.test(part) && !/[. ]$/.test(part) &&
    part.toLowerCase() !== '.git' && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))
}

// Resolve every component without following repository-supplied links.
// The returned plan never contains source text.
function inventory(root: string, conflicts: string[]) {
  const paths = new Set<string>()
  const observed = new Map<string, string>()
  function inspect(path: string) {
    if (!safe(path)) throw new Error('Unsafe migration path')
    let current = root
    for (const part of path.split('/')) {
      current = join(current, part)
      const stat = lstatSync(current, { throwIfNoEntry: false })
      if (!stat) return 'missing'
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()) ||
          realpathSync(current) !== current) return 'unsafe'
      if (stat.isFile()) return current === join(root, path) ? 'file' : 'unsafe'
    }
    return 'directory'
  }
  function scan(path: string) {
    if (paths.size >= 20000 || path.split('/').length > 64) throw new Error('Migration inventory limit')
    paths.add(path)
    if (inspect(path) !== 'directory') return
    for (const name of readdirSync(join(root, path)).sort()) {
      if (!safe(name)) { conflicts.push('unsafe-child:' + path); continue }
      scan(path + '/' + name)
    }
  }
  function read(path: string) {
    if (inspect(path) !== 'file') return
    const fd = openSync(join(root, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error('Unsupported migration file')
      const bytes = readFileSync(fd)
      const after = fstatSync(fd)
      if (bytes.length !== stat.size || stat.ctimeMs !== after.ctimeMs) throw new Error('Migration input changed')
      const sha256 = hash(bytes)
      if (observed.has(path) && observed.get(path) !== sha256) throw new Error('Inconsistent migration input')
      observed.set(path, sha256)
      return { bytes, mode: stat.mode & 0o777, sha256 }
    } finally { closeSync(fd) }
  }
  function json(path: string) {
    const file = read(path)
    if (!file) return
    try { return JSON.parse(file.bytes.toString()) } catch { conflicts.push('invalid-json:' + path) }
  }
  return { paths, inspect, scan, read, json }
}

// Store locations, never snippets or URLs which may carry private data.
function references(bytes: Buffer) {
  if (bytes.includes(0)) return undefined
  const locations: number[] = []
  let offset = bytes.indexOf(kit)
  while (offset >= 0 && locations.length < 128) {
    locations.push(offset)
    offset = bytes.indexOf(kit, offset + kit.length)
  }
  const external = bytes.includes('https://') || bytes.includes('http://') || bytes.includes('file://')
  if (locations.length || external) return { legacyByteOffsets: locations, truncated: offset >= 0, external }
}

function agentsBlock(bytes: Buffer) {
  const text = bytes.toString()
  const start = '<!-- project-agent-factory:start -->'
  const end = '<!-- project-agent-factory:end -->'
  const a = text.indexOf(start)
  const b = text.indexOf(end)
  if (a < 0 || b < a || a !== text.lastIndexOf(start) || b !== text.lastIndexOf(end)) return null
  return hash(text.slice(a, b + end.length))
}

function registrations(slug: string) {
  const skills = (base: string) => ['help', 'status'].map(suffix => base + '/' + slug + '-' + suffix + '/SKILL.md')
  return [
    { provider: 'codex', legacy: ['.codex/hooks.json', '.agents/skills/' + slug + '/SKILL.md'],
      target: skills('.agents/skills'), settings: ['.codex/config.toml'] },
    { provider: 'claude', legacy: [kit + '/.claude-plugin/marketplace.json',
      kit + '/plugins/' + slug + '-claude-plugin/.claude-plugin/plugin.json'],
      target: skills('.claude/skills'), settings: ['.claude/settings.json', '.claude/settings.local.json'] },
    { provider: 'opencode', legacy: [kit + '/activation/opencode/index.mjs', kit + '/opencode/package.json'],
      target: [...skills('.opencode/helm-' + slug), '.opencode/helm-' + slug + '-commands/index.mjs',
        '.opencode/helm-' + slug + '-commands/package.json', '.opencode/opencode.jsonc'],
      settings: ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json'] },
    { provider: 'dsh', legacy: [kit + '/activation/dsh/index.mjs', '.dsh/' + slug + '-project-kit.patch.yml'],
      target: [...skills('.dsh/' + slug + '-helm'), '.dsh/' + slug + '-helm/index.mjs'], settings: [] },
  ]
}

function preview(root: string) {
  const conflicts: string[] = []
  const { paths, inspect, scan, read, json } = inventory(root, conflicts)
  if (inspect(kit) === 'missing') return { conflicts: ['legacy-kit-missing'] }
  const state: unknown = json(statePath)
  if (!validateState(state)) throw new Error('Unsupported generation state')
  const slug = state.projectSlug
  if (slug.length > 57 || slug === 'helm-project') conflicts.push('command-collision-or-invalid-length')
  const destination = slug + '-helm'
  const profile = json(profilePath)
  if (![1, 2].includes(profile?.schemaVersion) || profile?.project?.slug !== slug ||
      read(profilePath)?.sha256 !== state.blueprintSha256) conflicts.push('profile-mismatch')
  if (state.factoryVersion !== '0.1.0') conflicts.push('unqualified-factory-version')
  const entries = new Map<string, Entry>()
  const unique = new Set<string>()
  for (const entry of state.files) {
    if (!safe(entry.path) || !/^(\.projectAgents\/|\.codex\/agents\/|\.agents\/skills\/|\.codex\/hooks\.json$)/.test(entry.path) ||
        entry.path === statePath || unique.has(entry.path.toLowerCase())) throw new Error('Invalid inventory entry')
    entries.set(entry.path, entry)
    unique.add(entry.path.toLowerCase())
    paths.add(entry.path)
  }
  if (!entries.has(profilePath) || !entries.has(catalogue)) conflicts.push('incomplete-generation-state')
  scan(kit)
  const providers = registrations(slug)
  for (const path of ['AGENTS.md', bindingFile, destination, profilePath, catalogue,
    ...providers.flatMap(item => [...item.legacy, ...item.target, ...item.settings])]) paths.add(path)
  for (const path of [destination, bindingFile]) {
    if (inspect(path) !== 'missing') conflicts.push('occupied:' + path)
  }
  const manifests = [bindingFile, ...['helm.lock.json', 'approved-blueprint.json', 'installation-profile.json',
    'runtime/README.md', 'runtime/workflows/help.md', 'runtime/workflows/status.md']
    .map(file => destination + '/' + file)]
  for (const path of manifests) paths.add(path)
  const activationPaths = new Set(providers.flatMap(item => item.target))
  if (inspect(kit + '/runtime') !== 'missing') conflicts.push('occupied:runtime')
  const workflows = json(catalogue)?.workflows
  const commands = new Set([slug, slug + '-memory', slug + '-self-learning'])
  const workflowIds: string[] = []
  if (!Array.isArray(workflows)) conflicts.push('missing-workflow-catalogue')
  else for (const workflow of workflows) {
    if (typeof workflow?.id !== 'string' || !/^[a-z0-9-]{1,100}$/.test(workflow.id)) {
      conflicts.push('invalid-workflow')
      continue
    }
    if (workflowIds.includes(workflow.id)) conflicts.push('duplicate-workflow:' + workflow.id)
    workflowIds.push(workflow.id)
    commands.add(slug + '-' + workflow.id.replace(/^project-/, ''))
  }
  if ([...Object.keys(aliases), ...Object.values(aliases)].some(name => commands.has(name))) conflicts.push('global-command-collision')
  const files = [...paths].sort().map(path => {
    const expected = entries.get(path)
    const kind = inspect(path)
    const file = kind === 'file' ? read(path) : undefined
    const ownership = expected?.ownership ?? (path === 'AGENTS.md' ? 'block' : path === statePath ? 'generation-state' :
      path.startsWith(kit + '/') ? 'project-owned' : 'external')
    const status = file && expected ? file.sha256 === expected.sha256 ? 'unchanged' : 'modified' : kind
    if (kind === 'unsafe' || (expected?.ownership === 'managed' && status !== 'unchanged') ||
        (expected && kind === 'directory')) conflicts.push(status + ':' + path)
    const blockSha256 = path === 'AGENTS.md' && file ? agentsBlock(file.bytes) : undefined
    if (path === 'AGENTS.md' && !blockSha256) conflicts.push('review-agents-block')
    const target = path === kit || path.startsWith(kit + '/') ? destination + path.slice(kit.length) : path
    if (target !== path && manifests.includes(target)) conflicts.push('manifest-collision:' + path)
    const action = manifests.includes(path) ? 'stage-manifest' :
      activationPaths.has(path) ? 'review-activation' :
      ownership === 'block' ? 'review-block-only' :
      ownership === 'managed' ? 'review-managed' :
      path === statePath ? 'archive' : target !== path ? 'preserve-bytes' : 'retain'
    return { path, target, ownership, status, action, expectedSha256: expected?.sha256,
      sha256: file?.sha256, mode: file?.mode, blockSha256,
      references: file && references(file.bytes) }
  })
  const byPath = new Map(files.map(file => [file.path, file]))
  const evidence = (paths: string[]) => paths.map(path => {
    const { status, sha256 } = byPath.get(path)!
    return { path, status, sha256 }
  })
  // An existing single PAF bridge stays in place via the compatibility path.
  // Do not merge, trust or execute arbitrary project configuration.
  const config = '.opencode/opencode.jsonc'
  let retainOpenCode = false
  if (profile?.opencode?.enabled && inspect(config) === 'file' && inspect(kit + '/activation/opencode/index.mjs') === 'file') {
    try {
      const value = JSON.parse(read(config)!.bytes.toString())
      const bridge = kit + '/activation/opencode'
      retainOpenCode = [join(root, bridge), '../' + bridge].some(path =>
        JSON.stringify(value) === JSON.stringify({ plugins: [path] }))
    } catch { /* Custom JSONC requires review. */ }
  }
  const registrationPlan = providers.map(({ provider, legacy, target, settings }) => {
    for (const path of target) {
      if (path === config && retainOpenCode) continue
      const file = byPath.get(path)!
      if (file.status !== 'missing' && file.ownership !== 'managed') conflicts.push('registration-occupied:' + path)
    }
    if (provider === 'opencode') {
      for (const path of settings) {
        if (byPath.get(path)?.status !== 'missing') conflicts.push('registration-occupied:' + path)
      }
    }
    const sharedPaths = target.filter(path => entries.has(path))
    const legacyPaths = [...legacy, ...sharedPaths]
    if (provider === 'opencode' && retainOpenCode) legacyPaths.push(config)
    const expected = provider === 'codex' || provider === 'claude' || profile?.[provider]?.enabled === true
    if (expected && !legacy.some(path => byPath.get(path)?.sha256)) conflicts.push('review-custom-registration:' + provider)
    return { provider, expected, sharedPaths, legacy: evidence(legacyPaths), target: evidence(target), settings: evidence(settings),
      legacyActive: 'unverified', targetActive: 'unverified', policy: 'verify-one-active-route-before-retirement' }
  })
  const routes = [
    ...(entries.has(kit + '/testing/specification-cli.mjs') ? specificationRoutes : []),
    ...(entries.has(kit + '/testing/cli.mjs') ? executionRoutes : []),
  ].map(({ legacy, id, cli }) => ({ legacy, id, command: 'helm-project ' + cli.join(' ') }))
  const marker = json(bindingFile)
  const projectId = typeof marker?.projectId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(marker.projectId)
    ? marker.projectId : null
  return { slug, destination, projectId, manifests: evidence(manifests),
    factoryVersion: /^\d+\.\d+\.\d+$/.test(state.factoryVersion) ? state.factoryVersion : null, stateVersion: state.schemaVersion,
    profileVersion: [1, 2].includes(profile?.schemaVersion) ? profile.schemaVersion : null,
    workflowIds, commands: [...commands], routes, files, registrations: registrationPlan, conflicts }
}

export function planMigration(cwd: string, bundle?: BundlePin) {
  const worktrees = migrationWorktrees(cwd).map(worktree => {
    if (!worktree.available) return { ...worktree, conflicts: ['unavailable-worktree'] }
    try { return { ...worktree, ...preview(worktree.root) } }
    catch { return { ...worktree, conflicts: ['invalid-or-unsafe-legacy-inventory'] } }
  })
  const slugs = new Set(worktrees.flatMap(item => 'slug' in item && item.slug ? [item.slug] : []))
  const blocked = slugs.size !== 1 || worktrees.some(item => item.conflicts.length)
  const plan = {
    schemaVersion: 1, state: blocked ? 'blocked' : 'awaiting-approval', readOnly: true,
    identity: 'preserve-project-id-across-worktrees', worktrees,
    conflicts: slugs.size > 1 ? ['worktree-slug-mismatch'] : [],
    factory: { installation: 'unverified', marketplaceAndCache: 'verify-separately' },
    branding: { from: 'Project Agent Factory', to: 'HeLm', aliases, retainThrough: '1.x', projectCommands: 'preserve', links: 'review-individually' },
    runtime: { target: bundle ?? null, activation: 'separate-approval', retain: 'until-sessions-and-jobs-finish' },
    data: { schemaMigration: 'separate-plan', history: 'preserve-verbatim', seeds: 'never-regenerate' },
    backup: { before: 'any-write', include: ['files-and-modes', 'registrations', 'settings', 'binding-and-runtime'],
      preconditions: ['approved-plan-digest', 'recheck-heads-and-hashes', 'exclusive-lock', 'private-snapshot-and-journal'] },
    cutover: ['stage-without-enabling-hooks', 'verify-new-registration-in-isolation',
      'switch-once-per-route', 'confirm-trust-and-restart'],
    rollback: ['stop-new-registration', 'restore-owned-changes-only', 'restore-old-binding', 'verify-hashes-links-and-access'],
    retirement: { approval: 'separate', requires: ['fresh-session', 'verify-memory-and-workflows',
      'verify-links-and-permissions', 'no-duplicate-hooks', 'drain-legacy-sessions-and-jobs'] },
  }
  return { ...plan, planDigest: hash(JSON.stringify(plan)) }
}
