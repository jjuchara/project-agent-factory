import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, readdir, symlink, access, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Ajv from 'ajv/dist/2020.js';
import { buildArtifacts, generateKit, planGeneration, validateBlueprint, validateKit } from '../scripts/project-agents.mjs';
import { createPlugin, createRole, allowedTools, ownsDirectory } from '../scripts/dsh/runtime.mjs';
import { bootstrap, bootstrapFlags } from '../scripts/dsh/bootstrap.mjs';

const fixture = JSON.parse(await readFile(new URL('./fixtures/software-blueprint.json', import.meta.url)));
const blueprint = () => ({ ...structuredClone(fixture), dsh: { enabled: true } });
const temporary = async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'paf-dsh-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
};

test('dsh is opt-in, schema checked, deterministic and reuses every shared workflow', async () => {
  const schema = JSON.parse(await readFile(new URL('../assets/project-blueprint.schema.json', import.meta.url)));
  const validate = new Ajv().compile(schema);
  for (const dsh of [null, [], {}, { enabled: 1 }, { enabled: true, agentModel: 'unknown' }]) {
    assert.throws(() => validateBlueprint({ ...fixture, dsh }));
    assert.equal(validate({ ...fixture, dsh }), false);
  }
  for (const input of [fixture, { ...fixture, dsh: { enabled: false } }]) {
    assert.equal(buildArtifacts(input).artifacts.some((item) => /\/dsh\//.test(item.relativePath)), false);
  }
  const input = blueprint();
  input.project.capabilityPacks.push('browser-testing');
  assert.equal(validate(input), true);
  const built = buildArtifacts(input);
  assert.deepEqual(buildArtifacts(input), built);
  for (const workflow of built.workflows) {
    const id = `${input.project.slug}-${workflow.id.replace(/^project-/, '')}`;
    assert.equal(built.artifacts.find((a) => a.relativePath === `.projectAgents/dsh/skills/${id}/SKILL.md`).content,
      built.artifacts.find((a) => a.relativePath === `.agents/skills/${id}/SKILL.md`).content);
  }
});

test('generation dry-run, update and removal preserve activation and project knowledge', async (t) => {
  const root = await temporary(t);
  const input = blueprint();
  const preview = await generateKit({ root, blueprint: input });
  assert.equal(preview.adapters.dsh.enabled, true);
  assert.ok(preview.managedSkills.added.some((skill) => skill.paths.some((p) => p.startsWith('.projectAgents/dsh/'))));
  assert.deepEqual(await readdir(root), []);
  await generateKit({ root, blueprint: input, write: true });
  await assert.rejects(access(path.join(root, '.dsh')));
  assert.ok((await planGeneration({ root, blueprint: input })).changes.every((c) => c.action === 'unchanged'));
  const activation = path.join(root, '.projectAgents/activation/dsh');
  await bootstrap({ directory: path.join(root, '.dsh'), plugin: path.join(activation, 'index.mjs'), id: 'test-kit', write: true });
  const overlay = await readFile(path.join(root, '.dsh/test-kit.patch.yml'), 'utf8');
  await writeFile(path.join(root, '.projectAgents/memory/MEMORY.md'), 'Durable user knowledge');
  input.project.summary = 'Updated project';
  await generateKit({ root, blueprint: input, write: true });
  assert.equal((await validateKit(root)).valid, true);
  const stateFile = path.join(root, '.projectAgents/generation-state.json');
  const state = await readFile(stateFile, 'utf8');
  const altered = JSON.parse(state);
  altered.files = altered.files.filter((file) => file.path !== '.projectAgents/dsh/runtime.mjs');
  await writeFile(stateFile, JSON.stringify(altered));
  assert.ok((await validateKit(root)).invalid.some((file) => file.status === 'untracked' && file.path.endsWith('/dsh/runtime.mjs')));
  await writeFile(stateFile, state);
  const runtime = path.join(root, '.projectAgents/dsh/runtime.mjs');
  const original = await readFile(runtime, 'utf8');
  await writeFile(runtime, original + '// user edit\n');
  delete input.dsh;
  await assert.rejects(generateKit({ root, blueprint: input, write: true }), /conflicts/);
  await writeFile(runtime, original);
  await generateKit({ root, blueprint: input, write: true });
  const bridge = await import(pathToFileURL(path.join(activation, 'index.mjs')));
  await bridge.apply({});
  assert.equal(await readFile(path.join(root, '.projectAgents/memory/MEMORY.md'), 'utf8'), 'Durable user knowledge');
  assert.equal(await readFile(path.join(root, '.dsh/test-kit.patch.yml'), 'utf8'), overlay);
  assert.equal((await validateKit(root)).valid, true);
  await bootstrap({ directory: path.join(root, '.dsh'), plugin: path.join(activation, 'index.mjs'), id: 'test-kit', write: true, disable: true });
  assert.deepEqual(await readdir(path.join(root, '.dsh')), []);
});

test('overlay bootstrap is explicit, idempotent and refuses modified or symlinked paths', async (t) => {
  const root = await temporary(t);
  const plugin = path.join(root, 'entry.mjs');
  await writeFile(plugin, 'export function apply() {}');
  const options = { directory: path.join(root, '.dsh'), plugin, id: 'example' };
  const preview = await bootstrap(options);
  assert.equal(preview.write, false);
  assert.deepEqual(await readdir(root), ['entry.mjs']);
  await bootstrap({ ...options, write: true });
  assert.equal((await bootstrap({ ...options, write: true })).action, 'unchanged');
  await writeFile(preview.path, '# user overlay\n');
  await assert.rejects(bootstrap({ ...options, write: true }), /conflict/);
  await assert.rejects(bootstrap({ ...options, write: true, disable: true }), /conflict/);
  const link = path.join(root, 'link');
  await symlink(options.directory, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(bootstrap({ ...options, directory: link }), /Symlink/);
  assert.throws(() => bootstrapFlags(['--check', '--write']), /Choose/);
  assert.throws(() => bootstrapFlags(['--directory']), /Unknown/);
  assert.throws(() => bootstrapFlags(['--unknown']), /Unknown/);
});

test('skills and context use the effective workspace and reload project memory', async (t) => {
  const root = await temporary(t);
  const outside = await temporary(t);
  await mkdir(path.join(root, 'nested/.git'), { recursive: true });
  await mkdir(path.join(root, 'subdir'));
  await symlink(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  const memoryDirectory = path.join(root, 'memory');
  const memory = path.join(memoryDirectory, 'memory.md');
  await mkdir(memoryDirectory);
  await writeFile(memory, 'Initial memory');
  const skill = path.join(root, 'SKILL.md');
  await writeFile(skill, '---\nname: example-help\ndescription: Help\n---\nHelp body');
  let provider;
  let context;
  const ctx = { skills: { registerProvider: (factory) => { provider = factory({}); } },
    tools: {}, workingDirectory: { get: (session) => session.directory },
    systemPrompt: { context: (definition) => { context = definition; } } };
  createPlugin({ id: 'example', root, skills: [{ id: 'example-help', description: 'Help', path: skill }],
    contextFiles: ['memory/memory.md'], learn: 'example-learn' }).apply(ctx);
  assert.equal(provider.list({ cwd: path.join(root, 'subdir') }).length, 1);
  for (const directory of [undefined, outside, path.join(root, 'escape'), path.join(root, 'nested')]) {
    assert.deepEqual(provider.list({ cwd: directory }), []);
    assert.equal(context.text({ agent: { session: { directory } } }), '');
  }
  const candidate = provider.list({ cwd: root })[0];
  assert.equal(provider.get(candidate, { cwd: root }).content, 'Help body');
  assert.equal(provider.get(candidate, { cwd: outside }), undefined);
  const request = { agent: { session: { directory: root } } };
  assert.match(context.text(request), /Initial memory/);
  await writeFile(memory, 'Updated memory');
  assert.match(context.text(request), /Updated memory/);
  await rm(memory);
  await writeFile(path.join(outside, 'memory.md'), 'Outside');
  if (process.platform === 'win32') {
    await rm(memoryDirectory, { recursive: true });
    await symlink(outside, memoryDirectory, 'junction');
  } else {
    await symlink(path.join(outside, 'memory.md'), memory, 'file');
  }
  assert.throws(() => context.text(request), /escapes project/);
  assert.equal(ownsDirectory(root, path.join(root, 'nested')), false);
});

test('role permissions deny undeclared and late scoped tools and ask for writes', async (t) => {
  const root = await temporary(t);
  const agents = buildArtifacts(blueprint()).agents;
  for (const agent of agents) {
    const allowed = allowedTools(agent, 'example_delegate');
    for (const name of ['webfetch', 'run_code', 'subagent', 'subagent_fork', 'mcp_browser_click']) assert.equal(allowed.includes(name), false);
    if (agent.sandboxMode === 'read-only') for (const name of ['bash', 'pwsh', 'write', 'edit', 'apply_patch']) assert.equal(allowed.includes(name), false);
  }
  let guard;
  let before;
  let refresh;
  let names = ['read', 'write', 'subagent'];
  let mask;
  const ctx = { tools: { definitions: () => names.map((name) => ({ name })), restrict: (filter) => { mask = filter; return () => {}; }, guard: (fn) => { guard = fn; } },
    workingDirectory: { get: (session) => session.directory }, systemPrompt: { section() {} },
    on: (name, fn) => { if (name === 'tools/change') refresh = fn; else before = fn; } };
  createRole({ id: 'example', root, agent: agents.find((a) => a.id === 'project-scout') }).apply(ctx);
  assert.deepEqual(mask.allow, ['read']);
  names.push('grep'); refresh();
  assert.deepEqual(mask.allow, ['grep', 'read']);
  const caller = { session: { directory: root } };
  assert.equal(guard({ name: 'read', agent: caller }), undefined);
  assert.match(guard({ name: 'write', agent: caller }), /not declared/);
  assert.match(guard({ name: 'late_mcp_tool', agent: caller }), /not declared/);
  assert.match(guard({ name: 'read' }), /outside/);
  assert.equal((await before({ name: 'write' }, async () => ({ kind: 'deny', reason: 'existing' }))).kind, 'deny');
  assert.equal((await before({ name: 'write' }, async () => ({ kind: 'allow' }))).kind, 'ask');
});

test('delegation obeys parent/root policies and requires native independent spawn', async (t) => {
  const root = await temporary(t);
  const agents = [{ id: 'reader', description: 'Read', allowedAgents: [] }, { id: 'writer', description: 'Write', allowedAgents: ['reader'] }];
  let tool;
  let activePreset;
  let started;
  const ctx = { skills: { registerProvider() {} }, systemPrompt: { context() {} }, workingDirectory: { get: () => root },
    inject: (_names, fn) => fn(ctx), effect() {},
    agentPresets: { composedPreset: () => activePreset },
    tools: { register: (definition) => { tool = definition; } },
    subagents: { getProvider: () => ({ capabilities: { agentPreset: true }, inheritsParentContext: false }), startActivation: async (request) => { started = request; return { name: 'reader' }; } } };
  createPlugin({ id: 'example', root, skills: [], agents, rootAllowedAgents: ['reader'], roleEntry: () => '' }).apply(ctx);
  const exec = { agent: { session: {}, ctx: {} }, signal: new AbortController().signal };
  const args = { role: 'reader', prompt: 'Inspect', description: 'Read context' };
  await tool.execute(args, exec);
  assert.equal(started.agentPreset, 'example/reader');
  assert.equal(started.signal, exec.signal);
  await assert.rejects(tool.execute({ ...args, role: 'writer' }, exec), /Root delegation/);
  activePreset = 'example/reader';
  await assert.rejects(tool.execute(args, exec), /not allowed/);
  activePreset = 'example/writer';
  await tool.execute(args, exec);
  ctx.subagents.getProvider = () => undefined;
  await assert.rejects(tool.execute(args, exec), /independent presets/);
  assert.throws(() => buildArtifacts({ ...fixture, dsh: { enabled: 'true' } }), /boolean/);
  const disabled = blueprint(); disabled.policies.delegation = 'disabled';
  const catalog = JSON.parse(buildArtifacts(disabled).artifacts.find((a) => a.relativePath.endsWith('/dsh/agents.json')).content);
  assert.ok(catalog.every((agent) => agent.allowedAgents.length === 0));
});

test('factory dsh skills preserve original resource paths and their CLI locator', async () => {
  const factory = await import('../dsh/index.mjs');
  let provider;
  factory.apply({ skills: { registerProvider: (fn) => { provider = fn({}); } } });
  const skills = provider.list();
  assert.equal(skills.length, 4);
  for (const skill of skills) {
    assert.ok(skill.path.endsWith(path.sep + path.join('skills', skill.name, 'SKILL.md')));
    await access(path.resolve(skill.resourceBase.path, '../../scripts/project-agents.mjs'));
  }
});
