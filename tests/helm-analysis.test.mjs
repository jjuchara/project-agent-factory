import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { buildSync } from 'esbuild'

const temporary = mkdtempSync(join(tmpdir(), 'helm-analysis-test-'))
after(() => rmSync(temporary, { recursive: true, force: true }))
const entry = join(temporary, 'entry.ts')
writeFileSync(entry, [
  'services/installer/transaction.ts', 'services/installer/update.ts', 'core/runtime-core/binding.ts',
  'services/installer/analysis.ts', 'adapters/managed-job-process.ts',
].map(path => `export * from ${JSON.stringify(join(process.cwd(), path))}`).join('\n'))
const bundle = join(temporary, 'test.cjs')
buildSync({ entryPoints: [entry], outfile: bundle, bundle: true, platform: 'node', format: 'cjs' })
const { planInstallation, applyInstallation, resolveBinding, updateProject, createAnalysisHost, managedJobProcess, previewManualBlueprint, requireBlueprintApproval } =
  createRequire(import.meta.url)(bundle)
const baseBlueprint = JSON.parse(readFileSync(new URL('./fixtures/software-blueprint.json', import.meta.url), 'utf8'))
const source = { id: 'notes', location: 'требования.md', authority: 'canonical', status: 'user-confirmed' }

function fixture() {
  const parent = mkdtempSync(join(temporary, 'project-'))
  const root = join(parent, 'source')
  mkdirSync(root)
  const file = join(root, source.location)
  writeFileSync(file, 'Первая редакция')
  const request = { slug: baseBlueprint.project.slug, answers: { goal: 'Initial setup' }, sources: [source] }
  const blueprint = { ...baseBlueprint, sources: [source] }
  return { parent, root, file, request, blueprint }
}

test('manual analysis requires explicit approval of the current blueprint and source snapshot', () => {
  const { parent, root, file, request, blueprint } = fixture()
  const preview = previewManualBlueprint(root, request, blueprint)
  assert.equal(preview.state, 'ready-for-approval')
  assert.deepEqual(requireBlueprintApproval(root, request, preview.proposal, preview.approvalDigest), preview)
  assert.throws(() => requireBlueprintApproval(root, request, preview.proposal, 'no approval'), /approval/)
  assert.throws(() => requireBlueprintApproval(root, request, {
    ...preview.proposal, blueprint: { ...blueprint, qualityCriteria: ['Different requirement'] },
  }, preview.approvalDigest), /approval/)
  assert.throws(() => requireBlueprintApproval(root, request, {
    ...preview.proposal, questions: ['Which source is authoritative?'],
  }, preview.approvalDigest), /approval/)
  assert.throws(() => previewManualBlueprint(root, request, {
    ...blueprint, sources: [{ ...source, authority: 'unknown' }],
  }), /provenance/)
  assert.throws(() => previewManualBlueprint(root, request, {
    ...blueprint, project: { ...blueprint.project, slug: 'different-slug' },
  }), /proposal/)
  assert.throws(() => previewManualBlueprint(root, request, {
    ...blueprint, sources: [source, source],
  }), /provenance/)
  assert.throws(() => previewManualBlueprint(root, { ...request, sources: [
    { ...source, location: '../outside' },
  ] }, blueprint), /Invalid or duplicate/)
  if (process.platform !== 'win32') {
    const outside = join(parent, 'outside')
    writeFileSync(outside, 'private')
    symlinkSync(outside, join(root, 'alias'))
    assert.throws(() => previewManualBlueprint(root, { ...request, sources: [
      { ...source, location: 'alias' },
    ] }, blueprint), /source unavailable/)
    rmSync(join(root, 'alias'))
  }
  writeFileSync(file, 'Вторая редакция')
  assert.throws(() => requireBlueprintApproval(root, request, preview.proposal, preview.approvalDigest), /stale/)
  assert.deepEqual(readdirSync(root), [source.location])
})

test('bootstrap process receives only the approved evidence, and its answer is bound to the exact job input', async () => {
  const { parent, root, file, request, blueprint } = fixture()
  const cwd = join(parent, 'worker')
  const journal = join(parent, 'journal')
  mkdirSync(cwd)
  mkdirSync(journal)
  writeFileSync(join(root, 'private.txt'), 'secret')
  const executable = join(parent, 'worker.cjs')
  writeFileSync(executable, `
    const assert = require('node:assert/strict')
    const { readFileSync, readdirSync } = require('node:fs')
    const job = JSON.parse(readFileSync(0, 'utf8'))
    assert.deepEqual(readdirSync(process.cwd()), [])
    assert.deepEqual(job.input.evidence.map(item => item.text), ['Первая редакция'])
    assert.equal(job.input.request.sources.length, 1)
    assert.equal(job.input.resultSchema.properties.blueprint.$ref, '#/$defs/blueprint')
    const proposal = {
      blueprint: ${JSON.stringify(blueprint)},
      references: job.input.evidence.map(({ id, sha256 }) => ({ id, sha256 })),
      questions: job.input.request.answers.goal === 'unknown' ? ['What is the goal?'] : [],
    }
    if (job.input.request.answers.goal === 'bad-hash') proposal.references[0].sha256 = 'f'.repeat(64)
    if (job.input.request.answers.goal === 'bad-schema') delete proposal.questions
    const { jobId, requestId } = job
    process.stdout.write(JSON.stringify({ jobId, requestId, error: false, output: JSON.stringify(proposal) }))
  `)
  const route = managedJobProcess({ executable: process.execPath, args: [executable], env: {} })
  const setup = { projectRoot: root, cwd, journal, route }
  assert.throws(() => createAnalysisHost({ ...setup, cwd: root }), /separate/)
  const host = createAnalysisHost(setup)
  async function complete(requestId, analysisRequest) {
    const submission = host.start(requestId, Date.now() + 5000, analysisRequest)
    assert.ok(submission.jobId, JSON.stringify(submission))
    for (let attempt = 0; attempt < 150; attempt++) {
      const current = host.status(submission.jobId)
      if (['succeeded', 'failed'].includes(current.status)) return current
      await delay(20)
    }
    assert.fail('Analysis did not produce a terminal result')
  }
  const receipt = await complete('valid', request)
  const preview = host.preview(receipt.jobId, request)
  assert.equal(preview.state, 'ready-for-approval')
  assert.deepEqual(preview.proposal.blueprint, blueprint)
  assert.deepEqual(requireBlueprintApproval(root, request, preview.proposal, preview.approvalDigest), preview)
  assert.throws(() => host.preview(receipt.jobId, { ...request, answers: { goal: 'Revised' } }), /changed/)
  const unresolved = { ...request, answers: { goal: 'unknown' } }
  const awaiting = await complete('unresolved', unresolved)
  const pending = host.preview(awaiting.jobId, unresolved)
  assert.equal(pending.state, 'needs-answers')
  assert.throws(() => requireBlueprintApproval(root, unresolved, pending.proposal, pending.approvalDigest), /approval/)
  const badHash = { ...request, answers: { goal: 'bad-hash' } }
  const mismatched = await complete('mismatch', badHash)
  assert.throws(() => host.preview(mismatched.jobId, badHash), /provenance/)
  assert.equal((await complete('invalid', { ...request, answers: { goal: 'bad-schema' } })).reason, 'invalid-output')
  assert.deepEqual(createAnalysisHost(setup).preview(receipt.jobId, request), preview)
  writeFileSync(file, 'Изменено после анализа')
  assert.throws(() => host.preview(receipt.jobId, request), /evidence changed/)
  assert.deepEqual(readdirSync(root).sort(), ['private.txt', source.location].sort())
})

test('installer preflight and preview work from the autonomous CLI and never write project files', () => {
  const { parent, root, request, blueprint } = fixture()
  const cli = join(parent, 'cli.cjs')
  buildSync({ entryPoints: ['core/runtime-core/cli.ts'], outfile: cli, bundle: true, platform: 'node', format: 'cjs' })
  const original = readdirSync(root)
  const preflight = runCli(cli, root, ['project', 'install', 'preflight'])
  assert.equal(preflight.result.route, 'clean-install')
  const analysis = cliRequest(cli, root, 'installer.analysis-preview', { request, blueprint }).result
  const settings = {
    request, proposal: analysis.proposal, approvedDigest: analysis.approvalDigest,
    projectId: 'approved-project-id', mode: 'orchestration', jobLimit: 3,
    providers: ['codex', 'dsh'], artifacts: { section: 'engineering' },
  }
  const plan = cliRequest(cli, root, 'installer.preview', settings).result
  assert.equal(plan.state, 'preview')
  assert.deepEqual(plan.project.services, ['agents', 'context', 'execution'])
  const optedIn = cliRequest(cli, root, 'installer.preview', { ...settings, bddSpecification: true }).result
  assert.deepEqual(optedIn.project.services, [...plan.project.services, 'test'])
  const execution = cliRequest(cli, root, 'installer.preview', { ...settings, bddExecution: true }).result
  assert.deepEqual(execution.project.services, [...plan.project.services, 'test', 'test.execution'])
  assert.equal(plan.jobLimit, 3)
  assert.equal(plan.artifacts.mode, 'local')
  assert.match(plan.artifacts.writeScope, /section-engineering/)
  assert.deepEqual(plan.activation.map(({ provider, approval }) => [provider, approval]),
    [['codex', 'separate'], ['dsh', 'separate']])
  assert.equal(cliRequest(cli, root, 'installer.preview', { ...settings, jobLimit: 0 }).error.code, 'invalid-input')
  assert.equal(cliRequest(cli, root, 'installer.preview', {
    ...settings, approvedDigest: 'a'.repeat(64),
  }).error.code, 'operation-failed')
  assert.deepEqual(readdirSync(root), original)
  mkdirSync(plan.paths.kit)
  const conflict = cliRequest(cli, root, 'installer.preview', settings).result
  assert.equal(conflict.state, 'blocked')
  assert.deepEqual(conflict.conflicts, ['kit-path-occupied'])
  writeFileSync(plan.paths.marker, '{}')
  assert.equal(runCli(cli, root, ['project', 'install', 'preflight']).result.route, 'update-or-migrate')
})

function runCli(cli, root, args, input, env = process.env) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', input, env })
  assert.ok(result.stdout, result.stderr)
  return JSON.parse(result.stdout)
}

function cliRequest(cli, root, operation, input, env) {
  return runCli(cli, root, ['request'], JSON.stringify({
    protocolVersion: 1, schemaVersion: 1, requestId: 'fixture', operation, input,
  }), env)
}

test('file plan is approved independently, resumes after a process exit, and preserves conflicts', () => {
  const { parent, root, request, blueprint, file } = fixture()
  const cli = join(parent, 'cli.cjs')
  buildSync({ entryPoints: ['core/runtime-core/cli.ts'], outfile: cli, bundle: true, platform: 'node', format: 'cjs' })
  const bindings = join(parent, 'machine', 'bindings')
  const env = { ...process.env, HELM_BINDINGS_DIR: bindings }
  const analysis = cliRequest(cli, root, 'installer.analysis-preview', { request, blueprint }, env).result
  const settings = {
    request, proposal: analysis.proposal, approvedDigest: analysis.approvalDigest,
    projectId: 'install-fixture', mode: 'orchestration', jobLimit: 2, providers: ['codex'], artifacts: {},
  }
  const input = {
    settings, files: [{ path: 'skills/help/SKILL.md', text: '# Local fixture' }, { path: 'README.md', text: 'Kit' }],
  }
  const draft = cliRequest(cli, root, 'installer.plan', input, env).result
  assert.ok(draft.planDigest)
  assert.equal(draft.files.length, 6)
  assert.equal(existsSync(bindings), false)
  assert.deepEqual(readdirSync(root), [source.location])
  for (const bad of ['../escape', 'skills/help/skill.md', 'approved-blueprint.json', 'directory/AUX.txt']) {
    assert.equal(cliRequest(cli, root, 'installer.plan', {
      ...input, files: [...input.files, { path: bad, text: 'invalid' }],
    }, env).error.code, 'operation-failed')
  }

  const args = ['project', 'install', 'apply']
  const approved = { ...input, approvedPlanDigest: draft.planDigest }
  const apply = value => runCli(cli, root, args, JSON.stringify(value), env)
  assert.equal(apply(input).error.code, 'invalid-input')
  assert.equal(cliRequest(cli, root, 'installer.apply', approved, env).error.code, 'effect-denied')
  assert.equal(apply({ ...approved, files: [{ path: 'README.md', text: 'changed' }] }).error.code, 'operation-failed')
  assert.equal(existsSync(bindings), false)
  writeFileSync(file, 'changed after approval')
  assert.equal(apply(approved).error.code, 'operation-failed')
  writeFileSync(file, 'Первая редакция')
  const binding = draft.files.at(-2).path
  const marker = draft.files.at(-1).path
  const interruption = join(parent, 'stop.cjs')
  writeFileSync(interruption, `
    const fs = require('node:fs')
    const linkSync = fs.linkSync
    fs.linkSync = (source, target) => {
      if (target === ${JSON.stringify(binding)}) process.exit(71)
      return linkSync(source, target)
    }
  `)
  const interrupted = spawnSync(process.execPath, ['--require', interruption, cli, ...args], {
    cwd: root, encoding: 'utf8', input: JSON.stringify(approved), env,
  })
  assert.equal(interrupted.status, 71, interrupted.stderr)
  assert.ok(existsSync(draft.journal))
  assert.equal(existsSync(binding), false)
  assert.equal(existsSync(marker), false)
  assert.equal(existsSync(draft.receiptPath), false)

  const installedFile = draft.files.find(entry => entry.path.endsWith('SKILL.md')).path
  assert.equal(readFileSync(installedFile, 'utf8'), '# Local fixture')
  writeFileSync(installedFile, 'local change')
  assert.equal(apply(approved).error.code, 'operation-failed')
  assert.equal(readFileSync(installedFile, 'utf8'), 'local change')
  assert.equal(existsSync(marker), false)
  writeFileSync(installedFile, '# Local fixture')

  const completed = apply(approved).result
  assert.equal(completed.state, 'awaiting-user')
  assert.deepEqual(completed.activation, [{ provider: 'codex', state: 'awaiting-approval' }])
  assert.deepEqual(apply(approved).result, completed)
  assert.equal(runCli(cli, root, ['project', 'status'], undefined, env).result.scope.projectId, 'install-fixture')
  const { receiptPath, ...receipt } = completed
  assert.deepEqual(JSON.parse(readFileSync(receiptPath, 'utf8')), receipt)
  assert.equal(existsSync(join(root, '.codex')), false)
})

test('pinned update excludes rival writers and restores only the approved snapshot after interruption', t => {
  const { parent, root, request, blueprint } = fixture()
  const state = join(parent, 'bindings')
  const analysis = previewManualBlueprint(root, request, blueprint)
  const settings = {
    request, proposal: analysis.proposal, approvedDigest: analysis.approvalDigest,
    projectId: 'update-fixture', mode: 'standalone', providers: ['codex'], artifacts: {},
  }
  function releasePin(release, updateVersion = 1) {
    const root = join(parent, release)
    mkdirSync(root)
    const data = JSON.stringify({ release, updateVersion, platform: 'fixture', schemaVersion: 1, protocolVersion: 1 })
    writeFileSync(join(root, 'release.json'), data)
    return { root, release, manifest: createHash('sha256').update(data).digest('hex') }
  }
  const first = releasePin('1.0.0')
  const second = releasePin('1.1.0')
  const plan = planInstallation(root, '', state, { settings }, first)
  applyInstallation(root, '', state, { settings, approvedPlanDigest: plan.planDigest }, first)
  const binding = () => resolveBinding(root, state)
  const update = (action, digest, target = second) => updateProject(binding(), state, target, action, digest)
  const kit = join(binding().anchor, binding().project.paths.kit)
  const lock = join(kit, 'helm.lock.json')
  const original = readFileSync(lock, 'utf8')
  const managed = join(kit, 'README.md')
  const text = readFileSync(managed, 'utf8')
  const seed = join(kit, 'notes.md')
  writeFileSync(seed, 'private')
  const { planDigest } = update('plan')
  assert.equal(update('check').planDigest, planDigest)
  assert.throws(() => update('plan', undefined, releasePin('2.0.0', 2)), /migration/)
  assert.throws(() => update('apply', 'a'.repeat(64)), /Plan changed/)
  writeFileSync(managed, 'edited')
  assert.throws(() => update('apply', planDigest), /modified/)
  assert.equal(readFileSync(managed, 'utf8'), 'edited')
  writeFileSync(managed, text)
  writeFileSync(lock, JSON.stringify({ ...JSON.parse(original), schemaVersion: 2 }))
  assert.throws(() => update('plan'), /Incompatible/)
  writeFileSync(lock, original)
  const fs = createRequire(import.meta.url)('node:fs')
  const rename = fs.renameSync
  const hook = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === lock) {
      assert.throws(() => update('apply', planDigest), /busy/)
      rename(from, to)
      throw new Error('interrupted')
    }
    rename(from, to)
  })
  assert.throws(() => update('apply', planDigest), /interrupted/)
  hook.mock.restore()
  assert.equal(update('check').state, 'recovery-required')
  assert.notEqual(readFileSync(lock, 'utf8'), original)
  writeFileSync(managed, 'foreign')
  assert.throws(() => update('recover', planDigest, first), /Foreign edit/)
  assert.equal(readFileSync(managed, 'utf8'), 'foreign')
  writeFileSync(managed, text)
  assert.equal(update('recover', planDigest, first).state, 'restored')
  assert.equal(readFileSync(lock, 'utf8'), original)
  assert.equal(update('apply', planDigest).state, 'updated')
  assert.equal(update('verify').state, 'current')
  assert.throws(() => update('rollback', planDigest), /Wrong update launcher/)
  assert.equal(update('rollback', planDigest, first).state, 'restored')
  assert.equal(readFileSync(seed, 'utf8'), 'private')
  assert.equal(update('verify', undefined, first).state, 'current')
})
