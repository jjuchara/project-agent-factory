import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { buildSync } from 'esbuild'
import { generateKit } from '../scripts/project-agents.mjs'

const temp = realpathSync(mkdtempSync(join(tmpdir(), 'helm-migration-')))
after(() => rmSync(temp, { recursive: true, force: true }))
const cli = join(temp, 'runtime.cjs')
buildSync({ entryPoints: ['core/runtime-core/cli.ts'], outfile: cli, bundle: true, platform: 'node', format: 'cjs' })
const sha = value => createHash('sha256').update(value).digest('hex')
const plan = cwd => JSON.parse(execFileSync(process.execPath, [cli, 'project', 'migrate', 'plan'],
  { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })).result
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
async function fixture(root, pack) {
  const blueprint = JSON.parse(readFileSync(new URL('./fixtures/software-blueprint.json', import.meta.url)))
  if (pack) blueprint.project.capabilityPacks = [pack]
  if (pack === 'browser-testing') {
    blueprint.opencode = { enabled: true }
    blueprint.dsh = { enabled: true }
  }
  await generateKit({ root, blueprint, write: true })
}

test('migration inventory binds all Git worktrees and preserves seed, evidence and BDD data', async () => {
  const root = mkdtempSync(join(temp, 'main-'))
  const linked = join(temp, 'linked checkout')
  git(root, 'init')
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '--allow-empty', '-m', 'fixture')
  git(root, 'worktree', 'add', '--detach', linked)
  await fixture(root, 'browser-testing')
  await fixture(linked, 'bdd-specification')
  const memory = '.projectAgents/memory/MEMORY.md'
  const history = '.projectAgents/evidence/custom.md'
  const secret = 'private note about .projectAgents/memory'
  writeFileSync(join(root, memory), secret)
  writeFileSync(join(root, history), secret)
  const snapshot = () => [root, linked].map(dir => readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => [entry.name, sha(readFileSync(join(entry.parentPath ?? entry.path, entry.name)))]))
  const before = snapshot()
  const result = plan(root)
  assert.equal(result.state, 'awaiting-approval', JSON.stringify(result.worktrees.map(item => item.conflicts)))
  assert.deepEqual(plan(linked), result)
  assert.deepEqual(snapshot(), before)
  assert.equal(JSON.stringify(result).includes(secret), false)
  assert.equal(result.worktrees.length, 2)
  const [main, other] = result.worktrees
  assert.equal(main.routes.length, 12)
  assert.equal(other.routes.length, 6)
  assert.ok(main.head)
  assert.ok(main.commands.includes('example-software-bdd-tests'))
  assert.equal(result.retirement.approval, 'separate')
  for (const provider of main.registrations) {
    assert.equal(provider.legacyActive, 'unverified')
    assert.ok(provider.legacy.some(item => item.sha256), provider.provider)
  }
  const find = path => main.files.find(file => file.path === path)
  assert.equal(find(memory).ownership, 'seed')
  assert.equal(find(memory).status, 'modified')
  assert.equal(find(history).sha256, sha(secret))
  assert.deepEqual(find(history).references.legacyByteOffsets, [secret.indexOf('.projectAgents')])
  assert.ok(main.registrations[0].sharedPaths.includes('.agents/skills/example-software-help/SKILL.md'))
  assert.equal(find(history).target, 'example-software-helm/evidence/custom.md')
  assert.equal(find(history).action, 'preserve-bytes')
  assert.ok(find('AGENTS.md').blockSha256)
  writeFileSync(join(linked, memory), 'new')
  assert.notEqual(plan(root).planDigest, result.planDigest)
  rmSync(join(linked, '.projectAgents'), { recursive: true })
  const missing = plan(root)
  assert.equal(missing.state, 'blocked')
  assert.deepEqual(missing.worktrees[1].conflicts, ['legacy-kit-missing'])
})

test('migration reports conflicting ownership, registration, links and destination without following external paths', async () => {
  const root = mkdtempSync(join(temp, 'plain-'))
  await fixture(root)
  const initial = plan(root)
  assert.equal(initial.state, 'awaiting-approval')
  assert.deepEqual(initial.worktrees[0].routes, [])
  const managed = '.projectAgents/README.md'
  const missing = '.codex/hooks.json'
  writeFileSync(join(root, managed), 'custom')
  rmSync(join(root, missing))
  mkdirSync(join(root, 'example-software-helm'))
  writeFileSync(join(root, 'AGENTS.md'), 'owner instructions only')
  mkdirSync(join(root, '.opencode'))
  writeFileSync(join(root, '.opencode/opencode.jsonc'), 'customized')
  const outside = mkdtempSync(join(temp, 'outside-'))
  writeFileSync(join(outside, 'private.txt'), 'private')
  symlinkSync(outside, join(root, '.projectAgents/link'), process.platform === 'win32' ? 'junction' : 'dir')
  const result = plan(root)
  assert.equal(result.state, 'blocked')
  const { conflicts } = result.worktrees[0]
  for (const conflict of ['occupied:example-software-helm', 'modified:' + managed, 'missing:' + missing,
    'review-agents-block', 'unsafe:.projectAgents/link', 'registration-occupied:.opencode/opencode.jsonc']) {
    assert.ok(conflicts.includes(conflict), conflict)
  }
  assert.equal(JSON.stringify(result).includes('private.txt'), false)
  const path = join(root, '.projectAgents/generation-state.json')
  const state = JSON.parse(readFileSync(path))
  state.files[0].path = '.projectAgents/../../outside'
  writeFileSync(path, JSON.stringify(state))
  assert.deepEqual(plan(root).worktrees[0].conflicts, ['invalid-or-unsafe-legacy-inventory'])
})

test('only the exact single local OpenCode bridge can be retained', async () => {
  const root = mkdtempSync(join(temp, 'bridge-'))
  await fixture(root, 'browser-testing')
  const config = '.opencode/opencode.jsonc'
  mkdirSync(join(root, '.opencode'), { recursive: true })
  const relative = '../.projectAgents/activation/opencode'
  const absolute = join(root, '.projectAgents/activation/opencode')
  function conflicts(value) {
    writeFileSync(join(root, config), JSON.stringify(value))
    return plan(root).worktrees[0].conflicts
  }
  for (const bridge of [absolute, relative]) assert.deepEqual(conflicts({ plugins: [bridge] }), [])
  for (const value of [
    { plugins: ['../' + relative] }, { plugins: [relative + '/../../other'] },
    { plugins: [relative, 'other'] }, { plugins: [relative], extra: true },
  ]) assert.ok(conflicts(value).includes('registration-occupied:' + config))
})
