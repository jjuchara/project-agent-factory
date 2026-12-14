import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { unpackCandidate } from '../scripts/helm/release-archive.mjs'
import { generateKit } from '../scripts/project-agents.mjs'

const temporary = mkdtempSync(join(tmpdir(), 'helm-bundle-test-'))
try {
  const [archive, digest, ...extra] = process.argv.slice(2)
  if (process.argv.length > 2 && (!archive || !digest || extra.length)) throw new Error('Expected archive and SHA-256')
  const first = archive ? join(temporary, 'candidate', 'bundle') : join(temporary, 'first')
  const second = join(temporary, 'second')
  const workspace = join(temporary, 'workspace')
  const standalone = join(temporary, 'standalone')
  const renderer = join(temporary, 'renderer.mjs')
  const blueprint = join(temporary, 'approved.json')
  mkdirSync(workspace)
  writeFileSync(renderer, 'export const version = 1\n')
  writeFileSync(blueprint, '{"projectId":"fixture"}')
  const build = output => execFileSync(process.execPath, [
    'scripts/build-helm-bundle.mjs', output, process.execPath, '0.1.0-alpha.1',
    '--blueprint', blueprint, renderer,
  ], { stdio: 'inherit' })
  const readLock = root => JSON.parse(readFileSync(join(root, 'helm.lock.json'), 'utf8'))
  if (archive) unpackCandidate(archive, digest, join(temporary, 'candidate'))
  else build(first)
  writeFileSync(renderer, 'export const version = 2\n')
  build(second)
  if (!archive) assert.equal(readLock(first).generation.blueprint, readLock(second).generation.blueprint)
  if (!archive) assert.notEqual(readLock(first).generation.id, readLock(second).generation.id)

  const pin = readLock(first)
  cpSync(first, standalone, { recursive: true })
  rmSync(first, { recursive: true })
  assert.deepEqual(readLock(standalone), pin)
  const binary = join(standalone, process.platform === 'win32' ? 'helm-project.exe' : 'helm-project')
  const env = {
    ...process.env,
    PATH: join(temporary, 'no-system-tools'),
    NODE_OPTIONS: '--invalid-option',
    HELM_BINDINGS_DIR: join(temporary, 'no-bindings'),
    HELM_VERIFIED_BUNDLE_MANIFEST: 'a'.repeat(64),
  }
  const run = () => spawnSync(binary, ['help'], { cwd: workspace, env, encoding: 'utf8' })
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).result.map(operation => operation.id), ['core.help', 'installer.preflight', 'installer.analysis-preview', 'installer.preview', 'installer.plan', 'installer.migration-plan'])
  const preflight = spawnSync(binary, ['project', 'install', 'preflight'], { cwd: workspace, env, encoding: 'utf8' })
  assert.equal(preflight.status, 0, preflight.stderr)
  assert.equal(JSON.parse(preflight.stdout).result.route, 'clean-install')
  const installer = process.platform === 'win32' ? 'install-windows.ps1' :
    process.platform === 'darwin' ? 'install-macos.sh' : 'install-linux.sh'
  const wrapper = join(standalone, installer)
  assert.ok(pin.artifacts[installer])
  const viaWrapper = (args = [], input) => {
    const shellArgs = process.platform === 'win32' ?
      ['-NoProfile', '-File', wrapper, '-BundleDirectory', standalone, '-ProjectDirectory', workspace] :
      [standalone, workspace]
    if (process.platform === 'win32' && input) {
      const file = join(temporary, 'installer input.json')
      writeFileSync(file, JSON.stringify(input))
      shellArgs.push('-InputFile', file)
    }
    const result = spawnSync(process.platform === 'win32' ? 'pwsh' : wrapper, [...shellArgs, ...args], {
      cwd: temporary, env: { ...env, PATH: process.env.PATH }, encoding: 'utf8',
      input: process.platform === 'win32' ? undefined : JSON.stringify(input),
    })
    assert.equal(result.status, 0, result.stderr + result.stdout)
    return JSON.parse(result.stdout).result
  }
  assert.equal(viaWrapper().route, 'clean-install')
  const invoke = (launcher, args, input, options = {}) => {
    const run = spawnSync(launcher, args, { cwd: workspace, env, ...options, encoding: 'utf8', input: JSON.stringify(input) })
    assert.ok(run.stdout, run.stderr)
    return JSON.parse(run.stdout)
  }
  const request = (operation, input, options) => invoke(binary, ['request'], {
    protocolVersion: 1, schemaVersion: 1, requestId: 'bundle', operation, input,
  }, options)
  const installBlueprint = JSON.parse(readFileSync(new URL('./fixtures/software-blueprint.json', import.meta.url), 'utf8'))
  installBlueprint.sources = []
  const legacy = join(temporary, 'legacy')
  mkdirSync(legacy)
  await generateKit({ root: legacy, blueprint: installBlueprint, write: true })
  const migration = invoke(binary, ['project', 'migrate', 'plan'], undefined, { cwd: legacy }).result
  assert.equal(migration.state, 'awaiting-approval')
  assert.equal(migration.runtime.target.manifest, pin.manifest)
  assert.deepEqual(request('installer.migration-plan', {}, { cwd: legacy }).result, migration)
  assert.equal(existsSync(join(legacy, installBlueprint.project.slug + '-helm')), false)
  const analysisRequest = { slug: installBlueprint.project.slug, sources: [], answers: {} }
  const analysis = request('installer.analysis-preview', { request: analysisRequest, blueprint: installBlueprint }).result
  const settings = {
    request: analysisRequest, proposal: analysis.proposal, approvedDigest: analysis.approvalDigest,
    projectId: 'bundle-fixture', mode: 'standalone', bddSpecification: true, providers: ['dsh'], artifacts: {},
  }
  const plan = request('installer.plan', { settings }).result
  assert.deepEqual(plan.release, { release: pin.release, manifest: pin.manifest })
  assert.equal(existsSync(env.HELM_BINDINGS_DIR), false)
  assert.ok(plan.files.some(file => file.path.endsWith(join('workflows', 'help.md'))))
  assert.equal(request('installer.plan', { settings, files: [{ path: 'README.md', text: 'Override' }] }).error.code,
    'operation-failed')
  const secondBinary = join(second, process.platform === 'win32' ? 'helm-project.exe' : 'helm-project')
  const apply = ['project', 'install', 'apply']
  const approved = { settings, approvedPlanDigest: plan.planDigest }
  assert.equal(invoke(secondBinary, apply, approved).error.code, 'operation-failed')
  assert.equal(existsSync(env.HELM_BINDINGS_DIR), false)
  const receipt = viaWrapper(apply, approved)
  assert.equal(receipt.state, 'awaiting-user')
  assert.deepEqual(receipt.release, plan.release)
  assert.deepEqual(invoke(binary, apply, approved).result, receipt)
  const status = ['project', 'status']
  assert.equal(invoke(binary, status).result.scope.projectId, 'bundle-fixture')
  writeFileSync(join(workspace, 'analyst.feature'), 'Feature: Add\n Scenario: Create\n  Given a form\n  Then an item exists\n')
  const inspected = invoke(binary, ['test', 'specification', 'inspect', '--input', 'analyst.feature'])
  assert.equal(inspected.result.scenarios.length, 1)
  assert.equal(existsSync(join(workspace, 'node_modules')), false)
  assert.equal(invoke(secondBinary, status).error.code, 'runtime-pin-mismatch')
  const projectLockFile = plan.files.find(file => file.path.endsWith('helm.lock.json')).path
  const projectLock = readFileSync(projectLockFile, 'utf8')
  assert.equal(JSON.parse(projectLock).manifest, pin.manifest)
  assert.equal(projectLock.includes(standalone), false)
  appendFileSync(projectLockFile, '\n')
  assert.equal(invoke(binary, status).error.code, 'binding-invalid')
  writeFileSync(projectLockFile, projectLock)
  const update = (action, approval) => invoke(secondBinary, ['project', 'update', action], approval)
  const next = update('plan').result
  assert.equal(next.state, 'available')
  const approval = { approvedPlanDigest: next.planDigest }
  assert.equal(update('apply', approval).result.state, 'updated')
  assert.equal(update('apply', approval).result.state, 'current')
  assert.equal(update('verify').result.state, 'current')
  assert.equal(invoke(binary, status).error.code, 'runtime-pin-mismatch')
  assert.equal(invoke(secondBinary, status).result.runtime.manifest, readLock(second).manifest)
  assert.equal(invoke(binary, ['project', 'update', 'rollback'], approval).result.state, 'restored')
  assert.equal(readFileSync(projectLockFile, 'utf8'), projectLock)
  assert.equal(invoke(binary, status).result.runtime.manifest, pin.manifest)
  const gitRoot = join(temporary, 'repository')
  const worktree = join(temporary, 'linked workspace')
  mkdirSync(gitRoot)
  const git = (...args) => execFileSync('git', ['-C', gitRoot, ...args], { stdio: 'pipe' })
  git('init')
  git('-c', 'user.name=Bundle Fixture', '-c', 'user.email=bundle@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'fixture')
  const gitOptions = { cwd: gitRoot, env: { ...env, PATH: process.env.PATH } }
  const gitAnalysis = request('installer.analysis-preview',
    { request: analysisRequest, blueprint: installBlueprint }, gitOptions).result
  const gitSettings = { ...settings, projectId: 'linked-bundle-fixture', providers: ['codex', 'claude', 'opencode', 'dsh'], proposal: gitAnalysis.proposal,
    approvedDigest: gitAnalysis.approvalDigest }
  const gitPlan = request('installer.plan', { settings: gitSettings }, gitOptions).result
  const gitReceipt = invoke(binary, apply, { settings: gitSettings, approvedPlanDigest: gitPlan.planDigest }, gitOptions).result
  git('worktree', 'add', '--detach', worktree)
  const linkedOptions = { ...gitOptions, cwd: worktree }
  const inherited = invoke(binary, status, undefined, linkedOptions).result
  assert.equal(inherited.scope.projectId, gitReceipt.scope.projectId)
  assert.notEqual(inherited.scope.workspaceId, gitReceipt.scope.workspaceId)
  assert.equal(inherited.runtime.manifest, pin.manifest)
  assert.equal(invoke(secondBinary, status, undefined, linkedOptions).error.code, 'runtime-pin-mismatch')
  const activationPreview = ['project', 'install', 'activation-plan', 'codex']
  const activate = ['project', 'install', 'activate', 'codex']
  assert.equal(invoke(binary, activationPreview).error.code, 'operation-failed')
  const codexPlan = invoke(binary, activationPreview, undefined, gitOptions).result
  assert.deepEqual(codexPlan.conflicts, [])
  assert.equal(existsSync(join(gitRoot, '.agents')), false)
  const codexApproval = { approvedPlanDigest: codexPlan.planDigest }
  assert.equal(invoke(binary, activate, codexApproval, linkedOptions).error.code, 'operation-failed')
  assert.equal(invoke(binary, activate, { approvedPlanDigest: 'a'.repeat(64) }, gitOptions).error.code, 'operation-failed')
  assert.equal(existsSync(join(gitRoot, '.agents')), false)
  const codexReceipt = invoke(binary, activate, codexApproval, gitOptions).result
  assert.equal(codexReceipt.state, 'awaiting-verification')
  assert.deepEqual(invoke(binary, activate, codexApproval, gitOptions).result, codexReceipt)
  assert.equal(existsSync(join(gitRoot, '.codex')), false)
  assert.equal(existsSync(join(worktree, '.agents')), false)

  const gitUpdate = ['project', 'update', 'plan']
  assert.equal(invoke(secondBinary, gitUpdate, undefined, linkedOptions).error.code, 'operation-failed')
  const gitDigest = invoke(secondBinary, gitUpdate, undefined, gitOptions).result.planDigest
  const gitApproval = { approvedPlanDigest: gitDigest }
  assert.equal(invoke(binary, ['request'], {
    protocolVersion: 1, schemaVersion: 1, requestId: 'update', operation: 'installer.update-apply',
    scope: gitReceipt.scope, input: gitApproval,
  }, gitOptions).error.code, 'effect-denied')
  assert.equal(invoke(secondBinary, ['project', 'update', 'apply'], gitApproval, gitOptions).result.state, 'updated')
  assert.equal(invoke(secondBinary, status, undefined, linkedOptions).result.runtime.manifest, readLock(second).manifest)
  const revised = invoke(secondBinary, activationPreview, undefined, gitOptions).result
  assert.notEqual(revised.receiptPath, codexPlan.receiptPath)
  assert.deepEqual(revised.conflicts, [])
  assert.equal(invoke(binary, ['project', 'update', 'rollback'], gitApproval, gitOptions).result.state, 'restored')
  assert.deepEqual(invoke(binary, activate, codexApproval, gitOptions).result, codexReceipt)

  const [modifiedSkill] = codexPlan.files
  const originalSkill = readFileSync(modifiedSkill.path, 'utf8')
  appendFileSync(modifiedSkill.path, 'User change\n')
  assert.deepEqual(invoke(binary, activationPreview, undefined, gitOptions).result.conflicts, [modifiedSkill.path])
  assert.equal(invoke(binary, activate, codexApproval, gitOptions).error.code, 'operation-failed')
  assert.match(readFileSync(modifiedSkill.path, 'utf8'), /User change/)
  writeFileSync(modifiedSkill.path, originalSkill)

  if (process.env.HELM_TEST_CODEX) {
    const { discoverCodexSkills } = await import('./helm-codex-activation.smoke.mjs')
    const nativeState = join(temporary, 'native')
    const names = new Set(codexPlan.files.map(({ name }) => name))
    const select = skills => skills.filter(skill => names.has(skill.name) && skill.enabled)
      .map(skill => realpathSync(skill.path)).sort()
    const expected = plan => plan.files.map(({ path }) => realpathSync(path)).sort()
    assert.deepEqual(select(await discoverCodexSkills(process.env.HELM_TEST_CODEX, nativeState, gitRoot)), expected(codexPlan))
    const unrelated = join(temporary, 'unrelated')
    mkdirSync(unrelated)
    assert.deepEqual(select(await discoverCodexSkills(process.env.HELM_TEST_CODEX, nativeState, unrelated)), [])
    const worktreePlan = invoke(binary, activationPreview, undefined, linkedOptions).result
    const worktreeApproval = { approvedPlanDigest: worktreePlan.planDigest }
    assert.equal(invoke(binary, activate, worktreeApproval, linkedOptions).result.state, 'awaiting-verification')
    const skills = await discoverCodexSkills(process.env.HELM_TEST_CODEX, nativeState, worktree)
    assert.deepEqual(select(skills), expected(worktreePlan))
    console.log('Fresh native Codex skill discovery passed in the project and linked worktree')
  }
  if (process.env.HELM_TEST_CODEX_LIVE) {
    const executable = process.env.HELM_TEST_CODEX_LIVE
    const statusSkill = codexPlan.files.find(({ name }) => name.endsWith('-status'))
    const expected = invoke(binary, status, undefined, gitOptions).result.scope
    const model = 'gpt-6.2-sol'
    const events = execFileSync(executable, [
      'exec', '--json', '--ephemeral', '--sandbox', 'read-only', '--color', 'never', '--model', model,
      '-c', 'mcp_servers={}', '-c', 'features.hooks=false', '-c', 'features.apps=false',
      '-c', 'features.memories=false', '-c', 'web_search="disabled"',
      'Use the $' + statusSkill.name + ' skill. The pinned HeLm launcher for this disposable fixture is at ' +
        JSON.stringify(binary) + '. Run the skill and report the resulting projectId and workspaceId. Use no other project or provider.',
    ], { cwd: gitRoot, encoding: 'utf8', env: { ...process.env, HELM_BINDINGS_DIR: env.HELM_BINDINGS_DIR },
      timeout: 90000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
      .trim().split('\n').map(line => JSON.parse(line))
    assert.ok(events.some(event => event.type === 'turn.completed'), 'Fresh Codex workflow must complete')
    const completed = events.filter(event => event.type === 'item.completed').map(event => event.item)
    assert.ok(completed.some(item => item.type === 'command_execution' && item.exit_code === 0 &&
      item.command.includes('helm-project') && item.command.includes('project status') &&
      item.aggregated_output.includes(expected.workspaceId)), 'Codex must run the pinned HeLm status command')
    const messages = completed.filter(item => item.type === 'agent_message').map(item => item.text).join('\n')
    assert.ok(messages.includes(expected.projectId) && messages.includes(expected.workspaceId),
      'Model must report the installed project and workspace scope')
    console.log('Fresh Codex model workflow passed with ' + model)
  }
  const other = join(temporary, 'other project')
  mkdirSync(other)
  function activateNative(provider, options) {
    const planCommand = ['project', 'install', 'activation-plan', provider]
    const applyCommand = ['project', 'install', 'activate', provider]
    const plan = invoke(binary, planCommand, undefined, options).result
    assert.deepEqual(plan.conflicts, [])
    const approval = { approvedPlanDigest: plan.planDigest }
    const result = invoke(binary, applyCommand, approval, options).result
    assert.equal(result.state, 'awaiting-verification')
    assert.deepEqual(invoke(binary, applyCommand, approval, options).result, result)
    return result
  }

  const claude = activateNative('claude', gitOptions)
  assert.ok(claude.files.every(({ path }) => path.includes(join('.claude', 'skills'))))
  for (const { name, path } of claude.files) {
    const skill = readFileSync(path, 'utf8')
    assert.ok(skill.startsWith('---\nname: ' + name + '\n'))
    assert.match(skill, /current worktree/)
  }
  assert.equal(existsSync(join(gitRoot, '.claude', 'settings.json')), false)
  const dsh = activateNative('dsh', gitOptions)
  const dshWorktree = activateNative('dsh', linkedOptions)
  const openCodeConfig = join(gitRoot, 'opencode.jsonc')
  writeFileSync(openCodeConfig, '// Existing config\n{}\n')
  const openCodePlan = ['project', 'install', 'activation-plan', 'opencode']
  const openCodeApply = ['project', 'install', 'activate', 'opencode']
  const blocked = invoke(binary, openCodePlan, undefined, gitOptions).result
  assert.deepEqual(blocked.conflicts, [realpathSync(openCodeConfig)])
  assert.equal(invoke(binary, openCodeApply, { approvedPlanDigest: blocked.planDigest }, gitOptions).error.code,
    'operation-failed')
  assert.equal(readFileSync(openCodeConfig, 'utf8'), '// Existing config\n{}\n')
  rmSync(openCodeConfig)
  const openCode = activateNative('opencode', gitOptions)
  const openCodeWorktree = activateNative('opencode', linkedOptions)
  const expectedNames = codexPlan.files.map(({ name }) => name).sort()
  const commandPlugin = await import(pathToFileURL(openCodeWorktree.files.find(({ path }) => path.endsWith('index.mjs')).path))
  const commands = []
  const prompts = []
  await commandPlugin.default.setup({
    app: { version: '2.4.1' },
    command: { transform: async callback => callback({ add: item => commands.push(item) }),
      reload: async () => {}, list: async () => commands },
    session: {
      get: async ({ sessionID }) => ({ location: { directory: sessionID === 'linked' ? worktree : gitRoot } }),
      prompt: async input => prompts.push(input),
    },
  })
  assert.deepEqual(commands.map(({ name }) => name).sort(), expectedNames)
  const statusCommand = commands.find(({ name }) => name.endsWith('-status'))
  await assert.rejects(() => statusCommand.execute({ sessionID: 'anchor', prompt: {}, delivery: 'queue' }), /another worktree/)
  await statusCommand.execute({ sessionID: 'linked', prompt: { text: 'Fixture' }, delivery: 'queue' })
  assert.deepEqual(prompts, [{ text: 'Fixture', sessionID: 'linked', delivery: 'queue', skills: [{ id: statusCommand.name }] }])

  if (process.env.HELM_TEST_OPENCODE) {
    const { discoverOpenCode } = await import('./helm-other-activation.smoke.mjs')
    for (const [index, [cwd, receipt]] of [[gitRoot, openCode], [worktree, openCodeWorktree], [other, undefined]].entries()) {
      const list = await discoverOpenCode(process.env.HELM_TEST_OPENCODE, join(temporary, 'opencode-state-' + index), cwd,
        receipt ? installBlueprint.project.slug + '-helm-commands' : undefined)
      const expected = receipt ? expectedNames : []
      if (receipt) assert.ok(list.plugins.some(plugin =>
        plugin.id === installBlueprint.project.slug + '-helm-commands' && plugin.state.status === 'active'),
      JSON.stringify(list.plugins.filter(plugin => plugin.source?.type !== 'builtin')))
      assert.deepEqual(list.skills.map(({ name }) => name).filter(name => expectedNames.includes(name)).sort(), expected,
        JSON.stringify({ cwd, skills: list.skills.map(({ name, path }) => ({ name, path })), commands: list.commands }))
      assert.deepEqual(list.commands.map(({ name }) => name).filter(name => expectedNames.includes(name)).sort(),
        expected, JSON.stringify({ cwd, skills: list.skills.map(({ name, path }) => ({ name, path })), commands: list.commands }))
    }
    console.log('Fresh OpenCode V2 plugin, skill and slash-command discovery passed in both worktrees')
  }

  if (process.env.HELM_TEST_DSH_NODE_MODULES) {
    const { discoverDsh } = await import('./helm-other-activation.smoke.mjs')
    await discoverDsh(process.env.HELM_TEST_DSH_NODE_MODULES, join(temporary, 'dsh-state'), [
      { cwd: gitRoot, receipt: dsh, outside: [worktree, other] },
      { cwd: worktree, receipt: dshWorktree, outside: [gitRoot, other] },
    ], expectedNames)
    console.log('Fresh DSH Cordis overlay, scoped discovery and revocation passed in both worktrees')
  }
  appendFileSync(join(standalone, 'runtime.cjs'), '\n')
  const modified = run()
  assert.equal(modified.status, 2)
  assert.equal(modified.stdout, '')
  assert.match(modified.stderr, /digest mismatch/)
  console.log('HeLm bundle smoke passed')
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
