import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { generateKit } from '../scripts/project-agents.mjs'
import { discoverCodexSkills } from './helm-codex-activation.smoke.mjs'
import { discoverDsh, discoverOpenCode } from './helm-other-activation.smoke.mjs'

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'helm-cutover-')))
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
const binary = process.platform === 'win32' ? 'helm-project.exe' : 'helm-project'
function build(revision) {
  const source = join(temp, 'source-' + revision)
  const destination = join(temp, 'bundle-' + revision)
  mkdirSync(source)
  for (const folder of ['core', 'services', 'assets', 'adapters', 'scripts']) {
    cpSync(resolve(folder), join(source, folder), { recursive: true })
  }
  symlinkSync(resolve('node_modules'), join(source, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const renderer = join(source, 'services/installer/render.ts')
  writeFileSync(renderer, readFileSync(renderer, 'utf8').replace('# HeLm help', '# HeLm help ' + revision))
  execFileSync(process.execPath, [join(source, 'scripts/build-helm-bundle.mjs'), destination,
    process.execPath, '1.0.0-migration.1'], { stdio: 'inherit' })
  return join(destination, binary)
}
function run(cwd, launcher, command, input, failure = false) {
  const result = spawnSync(launcher, command.split(' '), {
    cwd, env: { ...process.env, HELM_BINDINGS_DIR: join(temp, 'bindings') },
    encoding: 'utf8', input: JSON.stringify(input), maxBuffer: 16 * 1024 * 1024,
  })
  assert.equal(result.status, failure ? 1 : 0, command + ': ' + result.stderr + result.stdout.slice(0, 400))
  return JSON.parse(result.stdout).result
}

async function exercise(first, second, kind) {
  const root = join(temp, kind)
  const linked = join(temp, kind + '-linked')
  const fixture = join(temp, kind + '-fixture')
  const slug = 'cutover-' + kind
  const names = [slug + '-help', slug + '-status']
  const blueprint = JSON.parse(readFileSync(new URL('./fixtures/software-blueprint.json', import.meta.url)))
  Object.assign(blueprint.project, { slug, kind, capabilityPacks: [kind === 'analysis' ? 'bdd-specification' : 'browser-testing'] })
  Object.assign(blueprint, { opencode: { enabled: true }, dsh: { enabled: true } })
  mkdirSync(fixture)
  await generateKit({ root: fixture, blueprint, write: true })
  const memory = 'memory/MEMORY.md'
  const evidence = 'evidence/history.md'
  const local = path => join(fixture, '.projectAgents', path)
  writeFileSync(local(memory), '[Evidence](../evidence/history.md)\n')
  writeFileSync(local(evidence), 'Original .projectAgents history\n')
  mkdirSync(root)
  git(root, 'init')
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--allow-empty', '-m', 'fixture')
  git(root, 'worktree', 'add', '--detach', linked)
  for (const cwd of [root, linked]) cpSync(fixture, cwd, { recursive: true })
  const config = join(linked, '.opencode/opencode.jsonc')
  mkdirSync(dirname(config), { recursive: true })
  writeFileSync(config, JSON.stringify({ plugins: ['../.projectAgents/activation/opencode'] }))
  const configDigest = sha(config)
  const call = (command, input, fail) => run(root, first, 'project migrate ' + command, input, fail)
  const session = await import(pathToFileURL(join(root, '.projectAgents/testing/specification-cli.mjs')))
  const preview = call('plan')
  assert.equal(preview.state, 'awaiting-approval', JSON.stringify(preview.worktrees.map(tree => tree.conflicts)))
  const approval = { approvedPlanDigest: preview.planDigest }
  const managed = join(linked, '.projectAgents/README.md')
  const original = readFileSync(managed)
  writeFileSync(managed, 'foreign')
  call('apply', approval, true)
  assert.equal(readFileSync(managed, 'utf8'), 'foreign')
  assert.equal(existsSync(join(root, '.helm-project.json')), false)
  writeFileSync(managed, original)
  assert.equal(call('apply', approval).state, 'migrated')
  assert.equal(call('apply', approval).state, 'current')
  assert.equal(sha(config), configDigest)
  assert.equal(realpathSync(join(dirname(config), JSON.parse(readFileSync(config)).plugins[0])),
    join(linked, slug + '-helm/activation/opencode'))
  const scopes = []
  for (const cwd of [root, linked]) {
    const target = join(cwd, slug + '-helm')
    assert.equal(realpathSync(join(cwd, '.projectAgents')), target)
    for (const path of [memory, evidence, 'project-profile.json', 'testing/specification-cli.mjs']) {
      assert.equal(sha(join(target, path)), sha(local(path)))
    }
    assert.equal(realpathSync(join(target, 'memory', '../evidence/history.md')), join(target, evidence))
    const status = run(cwd, first, 'project status')
    scopes.push(status.scope)
    assert.equal(run(cwd, first, 'help').filter(item => item.id.startsWith('test.')).length, kind === 'analysis' ? 5 : 10)
    writeFileSync(join(cwd, 'sample.feature'), 'Feature: Example\n Scenario: Inspect\n  Given a case\n')
    const args = ['inspect-bdd', '--input', 'sample.feature']
    const compatibility = execFileSync(process.execPath, ['.projectAgents/testing/specification-cli.mjs', ...args], { cwd })
    assert.deepEqual(JSON.parse(compatibility), run(cwd, first, 'test specification inspect --input sample.feature'))
    const previous = await session.runSpecification('inspect-bdd', ['--input', join(cwd, 'sample.feature')])
    assert.equal(previous.scenarios.length, 1)
    if (kind === 'software') assert.ok(run(cwd, first, 'test infrastructure audit'))
  }
  assert.equal(scopes[0].projectId, scopes[1].projectId)
  assert.notEqual(scopes[0].workspaceId, scopes[1].workspaceId)
  const help = join(root, slug + '-helm/runtime/workflows/help.md')
  const profile = join(root, slug + '-helm/approved-blueprint.json')
  const before = sha(profile)
  const update = run(root, second, 'project update plan')
  const digest = { approvedPlanDigest: update.planDigest }
  assert.equal(run(root, second, 'project update apply', digest).state, 'updated')
  assert.equal(sha(profile), before)
  assert.match(readFileSync(help, 'utf8'), /HeLm help 2/)
  assert.equal(run(root, first, 'project update rollback', digest).state, 'restored')
  assert.match(readFileSync(help, 'utf8'), /HeLm help 1/)
  assert.equal(call('rollback', approval).state, 'restored')
  assert.deepEqual(call('plan'), preview)
  assert.equal(call('apply', approval).state, 'migrated')
  const receipts = {}
  for (const provider of ['claude', 'opencode', 'dsh']) {
    const plan = run(root, first, 'project install activation-plan ' + provider)
    assert.deepEqual(plan.conflicts, [])
    const activate = () => run(root, first, 'project install activate ' + provider, { approvedPlanDigest: plan.planDigest })
    receipts[provider] = activate()
    assert.deepEqual(activate(), receipts[provider])
    for (const item of receipts[provider].files) assert.equal(sha(item.path), item.sha256)
  }
  const codex = run(root, first, 'project install activation-plan codex')
  assert.equal(codex.conflicts.length, 2)
  assert.equal(sha(join(root, '.codex/hooks.json')), sha(join(fixture, '.codex/hooks.json')))
  const env = process.env
  if (env.HELM_TEST_CODEX) {
    const skills = await discoverCodexSkills(env.HELM_TEST_CODEX, join(temp, kind + '-codex'), root)
    assert.deepEqual(skills.filter(skill => skill.enabled && names.includes(skill.name)).map(skill => skill.name).sort(), names)
    assert.ok(skills.some(skill => skill.enabled && skill.name === slug + '-bdd-spec'))
    console.log(kind, 'Codex app-server retained commands')
  }
  if (env.HELM_TEST_OPENCODE) {
    const list = await discoverOpenCode(env.HELM_TEST_OPENCODE, join(temp, kind + '-oc'), root, slug + '-helm-commands')
    for (const entries of [list.skills, list.commands]) {
      assert.deepEqual(entries.map(item => item.name).filter(name => names.includes(name)).sort(), names)
    }
    console.log(kind, 'OpenCode active routes')
  }
  if (env.HELM_TEST_DSH_NODE_MODULES) {
    await discoverDsh(env.HELM_TEST_DSH_NODE_MODULES, join(temp, kind + '-dsh'),
      [{ cwd: root, receipt: receipts.dsh, outside: [linked, fixture] }], names)
    console.log(kind, 'DSH Cordis routes')
  }
  if (kind === 'software') {
    // Exercise replacement only in the disposable workspaces. Validate the
    // replacement in isolation before retiring the main legacy entry points.
    for (const cwd of [linked, root]) {
      const preview = run(cwd, first, 'project install activation-plan codex')
      for (const path of preview.conflicts) {
        const old = relative(cwd, path)
        assert.ok(names.some(name => old === join('.agents', 'skills', name, 'SKILL.md')))
        assert.equal(sha(path), sha(join(fixture, old)))
        const saved = join(temp, cwd === linked ? 'isolated' : 'retired', old)
        mkdirSync(dirname(saved), { recursive: true })
        renameSync(path, saved)
      }
      const ready = run(cwd, first, 'project install activation-plan codex')
      assert.deepEqual(ready.conflicts, [])
      receipts.codex = run(cwd, first, 'project install activate codex', { approvedPlanDigest: ready.planDigest })
      if (env.HELM_TEST_CODEX) {
        const list = await discoverCodexSkills(env.HELM_TEST_CODEX, join(temp, 'fresh-codex'), cwd)
        assert.deepEqual(list.filter(item => item.enabled && names.includes(item.name)).map(item => item.name).sort(), names)
      }
    }
    const config = join(root, '.claude/settings.local.json')
    writeFileSync(config, '{"user":true}')
    const runtime = run(root, first, 'project status').runtime
    for (const provider of ['codex', 'claude', 'opencode', 'dsh']) {
      const receipt = receipts[provider]
      const removePlan = () => run(root, first, 'project install removal-plan ' + provider)
      const remove = (plan, fail) => run(root, first, 'project install deactivate ' + provider,
        { approvedPlanDigest: plan.planDigest }, fail)
      const plan = removePlan()
      assert.deepEqual(plan.conflicts, [])
      assert.equal(plan.files.length, receipt.files.length)
      remove(receipt, true)
      const path = receipt.files[0].path
      const bytes = readFileSync(path)
      writeFileSync(path, 'local edit')
      assert.ok(removePlan().conflicts.includes(path))
      remove(plan, true)
      assert.equal(readFileSync(path, 'utf8'), 'local edit')
      writeFileSync(path, bytes)
      assert.equal(remove(plan).removed, receipt.files.length)
      for (const file of receipt.files) assert.equal(existsSync(file.path), false)
      assert.equal(remove(removePlan()).removed, 0)
      assert.equal(sha(join(root, '.projectAgents', memory)), sha(local(memory)))
      assert.equal(readFileSync(config, 'utf8'), '{"user":true}')
      assert.deepEqual(run(root, first, 'project status').runtime, runtime)
      if (provider === 'codex' && env.HELM_TEST_CODEX) {
        const list = await discoverCodexSkills(env.HELM_TEST_CODEX, join(temp, 'off-codex'), root)
        assert.equal(list.some(item => item.enabled && names.includes(item.name)), false)
      }
      if (provider === 'opencode' && env.HELM_TEST_OPENCODE) {
        const list = await discoverOpenCode(env.HELM_TEST_OPENCODE, join(temp, 'off-oc'), root)
        assert.equal(list.commands.some(item => names.includes(item.name)), false)
      }
      const activate = () => run(root, first, 'project install activate ' + provider, { approvedPlanDigest: receipt.planDigest })
      assert.deepEqual(activate(), receipt)
      assert.deepEqual(activate(), receipt)
      if (provider === 'codex' && env.HELM_TEST_CODEX) {
        const list = await discoverCodexSkills(env.HELM_TEST_CODEX, join(temp, 'on-codex'), root)
        assert.deepEqual(list.filter(item => item.enabled && names.includes(item.name)).map(item => item.name).sort(), names)
      }
      if (provider === 'opencode' && env.HELM_TEST_OPENCODE) {
        const list = await discoverOpenCode(env.HELM_TEST_OPENCODE, join(temp, 'on-oc'), root, slug + '-helm-commands')
        assert.deepEqual(list.commands.map(item => item.name).filter(name => names.includes(name)).sort(), names)
      }
      if (provider === 'dsh' && env.HELM_TEST_DSH_NODE_MODULES) {
        await discoverDsh(env.HELM_TEST_DSH_NODE_MODULES, join(temp, 'on-dsh'), [{ cwd: root, receipt, outside: [linked] }], names)
      }
      console.log(provider, 'deactivation, conflict refusal, and repeat activation passed')
    }
    const foreign = receipts.claude.files[0].path
    const bytes = readFileSync(foreign)
    renameSync(foreign, join(temp, 'foreign-original'))
    writeFileSync(foreign, bytes)
    assert.ok(run(root, first, 'project install removal-plan claude').conflicts.includes(foreign))
    assert.equal(sha(join(root, '.codex/hooks.json')), sha(join(fixture, '.codex/hooks.json')))
  }
  console.log(kind, 'migration, repeat, linked workspace, BDD, renderer update, rollback and local Claude checks passed')
}

try {
  const first = build(1)
  const second = build(2)
  for (const kind of ['analysis', 'software']) await exercise(first, second, kind)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
