import assert from 'node:assert/strict'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { after, test } from 'node:test'
import { buildSync } from 'esbuild'

const run = promisify(execFile)
const temporary = mkdtempSync(join(tmpdir(), 'helm-core-test-'))
after(() => rmSync(temporary, { recursive: true, force: true }))
const require = createRequire(import.meta.url)
const fixture = join(temporary, 'fixture.ts')
const modules = ['runtime-core/catalog', 'runtime-core/protocol', 'runtime-core/binding', 'platform-adapter-core/contract']
writeFileSync(fixture, modules.map(module => `export * from ${JSON.stringify(join(process.cwd(), 'core', module + '.ts'))}`).join('\n') + '\n')
writeFileSync(fixture, `export * from ${JSON.stringify(join(process.cwd(), 'services/artifacts/storage.ts'))}\n`, { flag: 'a' })
const cli = join(temporary, 'cli.cjs')
buildSync({ entryPoints: [fixture, 'core/runtime-core/cli.ts'], outdir: temporary, entryNames: '[name]', bundle: true, format: 'cjs', platform: 'node', outExtension: { '.js': '.cjs' } })
const {
  createCatalog, validResponse, checkTarget, nativeOperations, describeBinding, resolveBinding, bindingFile,
  describeArtifactDirectory, previewArtifactStorage, publishArtifact,
} = require(join(temporary, 'fixture.cjs'))

const scope = { projectId: 'sample', workspaceId: 'worktree' }
const authority = { scope, allowedEffects: ['read', 'delivery'], capabilities: ['context.receive'] }
const request = { schemaVersion: 1, protocolVersion: 1, requestId: 'req-1', scope, operation: 'context.deliver', input: 'test' }

test('operation protocol rejects invalid envelopes, versions, scope, effects, capabilities and input before dispatch', async () => {
  let calls = 0
  const operation = {
    id: 'context.deliver', scope: 'project', effects: ['read', 'delivery'], capability: 'context.receive',
    route: { cli: ['context', 'deliver'], native: 'context_deliver' },
    input: { type: 'string' }, result: { type: 'string' }, run: value => { calls++; return value },
  }
  assert.throws(() => createCatalog([{ ...operation, effects: [] }]), /Invalid operation declaration/)
  assert.throws(() => createCatalog([{ ...operation, effects: ['other'] }]), /Invalid operation declaration/)
  assert.throws(() => createCatalog([operation, operation]), /Invalid operation declaration/)
  const catalog = createCatalog([operation])
  const rejected = [
    [null, authority, 'invalid-request'],
    [{ ...request, requestId: '' }, authority, 'invalid-request'],
    [{ ...request, allowedEffects: ['write'] }, authority, 'invalid-request'],
    [{ ...request, protocolVersion: 2 }, authority, 'unsupported-version'],
    [{ ...request, schemaVersion: 2 }, authority, 'unsupported-version'],
    [{ ...request, operation: 'unknown' }, authority, 'unknown-operation'],
    [{ ...request, scope: { ...scope, workspaceId: 'other' } }, authority, 'scope-mismatch'],
    [request, { ...authority, allowedEffects: ['read'] }, 'effect-denied'],
    [request, { ...authority, capabilities: [] }, 'capability-unavailable'],
    [{ ...request, input: {} }, authority, 'invalid-input'],
  ]
  for (const [value, caller, code] of rejected) {
    const response = await catalog.dispatch(value, caller)
    assert.equal(response.error.code, code)
    assert.equal(response.requestId, value?.requestId || null)
    assert.equal(validResponse(response), true)
  }
  assert.equal(calls, 0)
  assert.deepEqual(catalog.list({ ...authority, allowedEffects: ['read'] }), [])
  assert.deepEqual(nativeOperations(catalog, authority), [{
    name: 'context_deliver', operation: 'context.deliver', scope: 'project', effects: ['read', 'delivery'],
  }])
  assert.deepEqual(nativeOperations(catalog, { ...authority, scope: undefined }), [])
  const response = await catalog.dispatch(request, authority)
  assert.equal(response.result, 'test')
  assert.equal(validResponse(response), true)
  assert.equal(validResponse({ ...response, error: { code: 'invalid-result' } }), false)
  assert.equal(calls, 1)
  const invalid = createCatalog([{ ...operation, run: () => undefined }])
  assert.equal((await invalid.dispatch(request, authority)).error.code, 'invalid-result')
})

test('adapter checks exact session identity, activation, effective role and native capability', () => {
  const identity = { ...scope, provider: 'fixture', instanceId: 'i', sessionId: 's', activationId: 'a' }
  const current = { identity, state: 'idle', effects: ['delivery'], capabilities: ['context.receive'] }
  const check = (target, session) => checkTarget(target, session, authority, 'delivery', 'context.receive')
  assert.equal(check(identity, current), undefined)
  assert.equal(check({ ...identity, sessionId: 'other' }, current), 'scope-mismatch')
  assert.equal(check({ ...identity, activationId: 'stale' }, current), 'scope-mismatch')
  assert.equal(check(identity, { ...current, state: 'exited' }), 'scope-mismatch')
  assert.equal(check(identity, { ...current, effects: ['read'] }), 'effect-denied')
  assert.equal(check(identity, { ...current, capabilities: [] }), 'capability-unavailable')
})

function writeProject(root, projectId, paths = {}) {
  writeFileSync(join(root, bindingFile), JSON.stringify({
    schemaVersion: 1, projectId, slug: projectId, mode: 'standalone', services: [], paths,
  }))
}

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
function repo(root) {
  mkdirSync(root)
  git(root, 'init')
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'fixture')
}

test('binding inherits canonical Git identity without trusting an adjacent or nested workspace', () => {
  const fixture = mkdtempSync(join(temporary, 'workspace-'))
  const anchor = join(fixture, 'anchor')
  const neighbor = join(fixture, 'neighbor')
  const attached = join(fixture, 'attached')
  const detached = join(fixture, 'detached')
  const nested = join(attached, 'nested')
  const state = join(fixture, 'state')
  mkdirSync(state)
  repo(anchor)
  repo(neighbor)
  git(anchor, 'worktree', 'add', '-b', 'fixture-worktree', attached)
  writeProject(anchor, 'project')
  const bind = root => {
    const { key, record } = describeBinding(root)
    writeFileSync(join(state, key + '.json'), JSON.stringify(record))
  }
  bind(anchor)
  git(anchor, 'worktree', 'add', '--detach', detached)
  const main = resolveBinding(anchor, state)
  const existing = resolveBinding(attached, state)
  const created = resolveBinding(detached, state)
  assert.equal(existing.scope.projectId, main.scope.projectId)
  assert.equal(created.scope.projectId, main.scope.projectId)
  assert.equal(new Set([main, existing, created].map(binding => binding.scope.workspaceId)).size, 3)
  assert.equal(resolveBinding(neighbor, state), undefined)
  mkdirSync(nested)
  writeProject(nested, 'nested')
  assert.throws(() => resolveBinding(nested, state), /local binding/)
  bind(nested)
  assert.equal(resolveBinding(nested, state).scope.projectId, 'nested')
  if (process.platform !== 'win32') {
    const alias = join(fixture, 'alias')
    symlinkSync(attached, alias)
    assert.deepEqual(resolveBinding(alias, state).scope, existing.scope)
    symlinkSync(neighbor, join(anchor, 'escape'))
    writeProject(anchor, 'project', { artifacts: 'escape/output' })
    assert.throws(() => resolveBinding(anchor, state), /escapes/)
    rmSync(join(anchor, 'escape'))
    symlinkSync(neighbor, join(detached, 'escape'))
    assert.throws(() => resolveBinding(detached, state), /escapes/)
    writeProject(anchor, 'project')
  }
  const nonGit = join(fixture, 'nongit')
  mkdirSync(nonGit)
  writeProject(nonGit, 'nongit')
  bind(nonGit)
  assert.equal(resolveBinding(nonGit, state).scope.projectId, 'nongit')
  writeProject(nonGit, 'changed')
  assert.throws(() => resolveBinding(nonGit, state), /identity changed/)
  writeProject(nonGit, 'nongit')
  const oldScope = resolveBinding(nonGit, state).scope
  const moved = join(fixture, 'moved')
  renameSync(nonGit, moved)
  assert.throws(() => resolveBinding(moved, state), /local binding/)
  bind(moved)
  assert.equal(resolveBinding(moved, state).scope.projectId, oldScope.projectId)
  assert.notEqual(resolveBinding(moved, state).scope.workspaceId, oldScope.workspaceId)

  const call = (cwd, args, input) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd, env: { ...process.env, HELM_BINDINGS_DIR: state }, input, encoding: 'utf8',
    })
    assert.ok(result.stdout, result.stderr)
    const value = JSON.parse(result.stdout)
    assert.equal(validResponse(value), true)
    assert.equal(result.status, value.error ? 1 : 0)
    return value
  }
  const globalOperations = ['core.help', 'installer.preflight', 'installer.analysis-preview', 'installer.preview', 'installer.plan', 'installer.migration-plan']
  assert.deepEqual(call(neighbor, ['help']).result.map(item => item.id), globalOperations)
  assert.equal(call(neighbor, ['project', 'install', 'preflight']).result.route, 'clean-install')
  assert.equal(call(anchor, ['project', 'install', 'preflight']).result.route, 'update-or-migrate')
  assert.equal(call(nested, ['project', 'status']).result.scope.projectId, 'nested')
  assert.deepEqual(call(attached, ['help']).result.map(item => item.id), [
    ...globalOperations, 'installer.activation-plan-codex', 'installer.activation-plan-claude',
    'installer.activation-plan-opencode', 'installer.activation-plan-dsh', 'project.status', 'agents.discover', 'context.export', 'context.validate',
  ])
  const discovery = call(attached, ['agents', 'discover']).result
  assert.equal(discovery.nextAction, 'open-session-in-workspace')
  assert.deepEqual(new Set(discovery.workspaces.map(entry => entry.scope.workspaceId)),
    new Set([main, existing, created].map(entry => entry.scope.workspaceId)))
  assert.equal(discovery.workspaces.find(entry => entry.scope.workspaceId === created.scope.workspaceId).detached, true)
  const status = call(attached, ['project', 'status']).result
  assert.equal(status.scope.workspaceId, existing.scope.workspaceId)
  assert.equal(status.artifacts.mode, 'local')
  assert.equal(status.artifacts.root, join(main.root, '.helm-project', 'artifacts'))
  assert.equal(status.artifacts.projectPrefix, previewArtifactStorage(main).projectPrefix)
  assert.notEqual(status.artifacts.writeScope, previewArtifactStorage(main).writeScope)
  assert.equal(existsSync(status.artifacts.root), false)
  const mainArtifact = publishArtifact(main, 'jobs', 'same-id', Buffer.from('{"from":"main"}'))
  const attachedArtifact = publishArtifact(existing, 'jobs', 'same-id', Buffer.from('{"from":"attached"}'))
  assert.notEqual(mainArtifact.path, attachedArtifact.path)
  assert.equal(readFileSync(mainArtifact.path, 'utf8'), '{"from":"main"}')
  assert.equal(readFileSync(attachedArtifact.path, 'utf8'), '{"from":"attached"}')

  const external = join(fixture, 'shared artifacts')
  mkdirSync(external)
  const approvedStorage = { section: 'frontend', external: describeArtifactDirectory(external) }
  const plan = describeBinding(anchor, approvedStorage)
  assert.deepEqual(plan.scope, main.scope)
  const approvedPreview = previewArtifactStorage({ scope: plan.scope, anchor, artifactStorage: approvedStorage })
  assert.equal(approvedPreview.mode, 'external')
  assert.deepEqual(readdirSync(external), [])
  writeFileSync(join(state, plan.key + '.json'), JSON.stringify(plan.record))
  assert.equal(call(attached, ['project', 'status']).result.artifacts.projectPrefix, approvedPreview.projectPrefix)
  assert.deepEqual(readdirSync(external), [])
  const now = Date.now()
  const context = { ...request, operation: 'context.export', scope: existing.scope, input: { draft: {
    revision: 1, createdAt: now, expiresAt: now + 60_000, source: existing.scope, target: main.scope,
    provenance: { author: 'Fixture', sourceId: 'fixture' }, goal: 'Continue the fixture', evidence: [],
  } } }
  const exported = call(attached, ['request'], JSON.stringify(context)).result
  assert.equal(exported.valid, true)
  const validate = { ...context, operation: 'context.validate', input: exported.package }
  assert.equal(call(attached, ['request'], JSON.stringify(validate)).result.valid, true)
  assert.equal(call(anchor, ['request'], JSON.stringify(validate)).error.code, 'scope-mismatch')
  const foreignRequest = { ...request, operation: 'project.status', input: {}, scope: main.scope }
  assert.equal(call(attached, ['request'], JSON.stringify(foreignRequest)).error.code, 'scope-mismatch')
  assert.equal(call(attached, ['request'], '{').error.code, 'invalid-request')
})

test('external artifacts retry safely and reject collisions, root replacement and symbolic links', async () => {
  const parent = mkdtempSync(join(temporary, 'artifact-storage-'))
  const external = join(parent, 'shared артефакты')
  const offline = join(parent, 'offline')
  mkdirSync(external)
  const binding = {
    anchor: parent, scope: { projectId: 'example:project', workspaceId: 'a'.repeat(64) },
    artifactStorage: { external: describeArtifactDirectory(external), section: 'frontend' },
  }
  const preview = previewArtifactStorage(binding)
  assert.equal(preview.state, 'available')
  assert.deepEqual(readdirSync(external), [])
  assert.throws(() => previewArtifactStorage({
    ...binding, artifactStorage: { ...binding.artifactStorage, section: '../escape' },
  }), /section/)
  const bytes = Buffer.from('{"ready":true}')
  assert.throws(() => publishArtifact(binding, 'jobs', '../escape', bytes), /record/)
  const first = publishArtifact(binding, 'jobs', 'job:1', bytes)
  assert.equal(first.state, 'created')
  assert.deepEqual(publishArtifact(binding, 'jobs', 'job:1', bytes), { path: first.path, state: 'existing' })
  assert.throws(() => publishArtifact(binding, 'jobs', 'job:1', Buffer.from('{}')), /collision/)
  assert.equal(readdirSync(join(preview.writeScope, 'jobs')).length, 1)
  assert.deepEqual(readFileSync(first.path), bytes)

  renameSync(external, offline)
  assert.equal(previewArtifactStorage(binding).state, 'unavailable')
  assert.throws(() => publishArtifact(binding, 'jobs', 'job:2', bytes), /ENOENT/)
  mkdirSync(external)
  assert.equal(previewArtifactStorage(binding).state, 'unavailable')
  assert.throws(() => publishArtifact(binding, 'jobs', 'job:2', bytes), /identity changed/)
  assert.deepEqual(readdirSync(external), [])
  rmSync(external, { recursive: true })
  renameSync(offline, external)
  assert.equal(publishArtifact(binding, 'jobs', 'job:2', bytes).state, 'created')
  const worker = `
    const { publishArtifact } = require(process.argv[1])
    const [binding, value] = process.argv.slice(2)
    const result = publishArtifact(JSON.parse(binding), 'context', 'parallel', Buffer.from(value))
    process.stdout.write(result.state)
  `
  const workers = await Promise.all(['{}', '{}'].map(value => run(process.execPath, [
    '-e', worker, join(temporary, 'fixture.cjs'), JSON.stringify(binding), value,
  ])))
  assert.deepEqual(workers.map(({ stdout }) => stdout).sort(), ['created', 'existing'])
  assert.equal(readdirSync(join(preview.writeScope, 'context')).length, 1)
  assert.notEqual(
    previewArtifactStorage({ ...binding, scope: { ...binding.scope, projectId: 'example:other' } }).projectPrefix,
    preview.projectPrefix,
  )

  if (process.platform !== 'win32') {
    rmSync(join(preview.writeScope, 'context'), { recursive: true })
    symlinkSync(parent, join(preview.writeScope, 'context'))
    assert.equal(previewArtifactStorage(binding).state, 'unavailable')
    assert.throws(() => publishArtifact(binding, 'context', 'handoff', bytes), /Unsafe artifact directory/)
    rmSync(first.path)
    symlinkSync(join(preview.writeScope, 'jobs', 'absent'), first.path)
    assert.throws(() => publishArtifact(binding, 'jobs', 'job:1', bytes), /collision/)
  }
})

test('BDD catalog dispatch is opt-in, workspace scoped and write gated', () => {
  const root = mkdtempSync(join(temporary, 'spec-'))
  const state = mkdtempSync(join(temporary, 'state-'))
  writeProject(root, 'analyst')
  const { key, record } = describeBinding(root)
  writeFileSync(join(state, key + '.json'), JSON.stringify(record))
  const call = (args, input) => {
    const proc = spawnSync(process.execPath, [cli, ...args], {
      cwd: root, env: { ...process.env, HELM_BINDINGS_DIR: state }, input: JSON.stringify(input), encoding: 'utf8',
    })
    assert.ok(proc.stdout, proc.stderr)
    return JSON.parse(proc.stdout)
  }
  const inspect = ['test', 'specification', 'inspect', '--input']
  assert.equal(call([...inspect, 'ready.feature']).error.code, 'unknown-operation')
  const marker = join(root, bindingFile)
  writeFileSync(marker, JSON.stringify({ ...JSON.parse(readFileSync(marker)), services: ['test'] }))
  const scope = resolveBinding(root, state).scope
  const file = 'ready.feature'
  writeFileSync(join(root, file), 'Feature: Add\n Scenario: Create\n  Given a form\n  Then an item exists\n')
  const registry = call([...inspect, file]).result
  assert.equal(registry.scenarios.length, 1)
  assert.deepEqual(call(['request'], { ...request, scope, operation: 'test.specification.inspect',
    input: { args: ['--input', file] } }).result, registry)
  assert.equal(call([...inspect, '../fixture.ts']).error.code, 'operation-failed')
  symlinkSync(temporary, join(root, 'link'), 'junction')
  assert.equal(call([...inspect, 'link/fixture.ts']).error.code, 'operation-failed')
  const metadata = {
    gitlab: { projectPath: 'demo/spec', commitSha: 'a'.repeat(40), bundlePath: 'bundle' },
    approval: { status: 'approved', owner: 'Analyst', approvedAt: '2026-11-07T10:00:00Z' },
    sources: [{ path: file, sha256: 'a'.repeat(64) }],
  }
  for (const [name, data] of Object.entries({ registry, metadata, diagnostics: {} })) {
    writeFileSync(join(root, name), JSON.stringify(data))
  }
  const args = ['--registry', 'registry', '--metadata', 'metadata', '--diagnostics', 'diagnostics',
    '--feature', file, '--output', 'bundle']
  const prepare = ['test', 'bundle', 'prepare', ...args]
  assert.equal(call(prepare).error.code, 'effect-denied')
  assert.equal(call(['request'], { ...request, scope, operation: 'test.bundle.prepare',
    input: { args: [...args, '--write'] } }).error.code, 'effect-denied')
  assert.equal(existsSync(join(root, 'bundle')), false)
  assert.equal(call([...prepare, '--write']).result.specReady, true)
  assert.equal(call(['test', 'bundle', 'validate', '--bundle', 'bundle']).result.valid, true)
})

test('BDD execution requires specification and gates infrastructure writes and evidence by workspace', () => {
  const root = mkdtempSync(join(temporary, 'execution-'))
  const state = mkdtempSync(join(temporary, 'bindings-'))
  writeProject(root, 'code')
  const { key, record } = describeBinding(root)
  writeFileSync(join(state, key + '.json'), JSON.stringify(record))
  const marker = join(root, bindingFile)
  const enable = services => writeFileSync(marker, JSON.stringify({ ...JSON.parse(readFileSync(marker)), services }))
  const call = (...args) => {
    const proc = spawnSync(process.execPath, [cli, 'test', ...args], {
      cwd: root, env: { ...process.env, HELM_BINDINGS_DIR: state }, encoding: 'utf8',
    })
    assert.ok(proc.stdout, proc.stderr)
    return JSON.parse(proc.stdout)
  }
  for (const services of [['test'], ['test.execution']]) {
    enable(services)
    assert.equal(call('infrastructure', 'audit').error.code, 'unknown-operation')
  }
  enable(['test', 'test.execution'])
  assert.equal(call('infrastructure', 'audit').result.liveChecks.browser, 'not-run')
  assert.equal(call('infrastructure', 'plan', '--root', '..').error.code, 'operation-failed')
  const plan = call('infrastructure', 'plan').result
  const apply = ['infrastructure', 'apply', '--plan', 'plan.json']
  const save = (file, value) => writeFileSync(join(root, file), JSON.stringify(value))
  save('plan.json', plan)
  assert.equal(call(...apply).error.code, 'effect-denied')
  const modified = structuredClone(plan)
  modified.changes[0].content = '{}'
  save('plan.json', modified)
  assert.equal(call(...apply, '--write').error.code, 'operation-failed')
  assert.equal(existsSync(join(root, 'package.json')), false)
  save('plan.json', plan)
  assert.deepEqual(call(...apply, '--write').result.executed, [])
  assert.equal(call('schemas', 'list').result.length, 6)
  assert.equal(call('data', 'validate', '--type', 'testing-profile', '--input', '.projectAgents/testing/profile.json').result.valid, true)
  save('registry.json', { scenarios: [] })
  save('report.json', { stats: { startTime: new Date(Date.now() + 1000).toISOString() }, suites: [] })
  const run = call('results', 'import', '--registry', 'registry.json', '--input', 'report.json').result
  assert.equal(run.kind, 'run-evidence')
  save('run.json', run)
  save('mapping.json', { scenarios: [] })
  const coverage = ['coverage', 'check', '--registry', 'registry.json', '--mapping', 'mapping.json', '--run', 'run.json']
  assert.equal(call(...coverage).result.valid, false)
  writeFileSync(join(root, 'tests/e2e/fixtures.ts'), '// user changes')
  assert.equal(call(...coverage).error.code, 'operation-failed')
  assert.equal(call('infrastructure', 'plan').result.blockers.length, 1)
})
