import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, symlink, access, readdir, realpath, rm, lstat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Ajv from 'ajv/dist/2020.js';
import { buildArtifacts, generateKit, validateBlueprint, validateKit, planGeneration } from '../scripts/project-agents.mjs';
import { permissionsForAgent } from '../scripts/opencode/render.mjs';
import { createPlugin } from '../scripts/opencode/runtime.mjs';
import { bootstrap, editPlugins, parseJsonc } from '../scripts/opencode/bootstrap.mjs';
import { auditInfrastructure } from '../scripts/testing/infra.mjs';

const fixture = JSON.parse(await readFile(new URL('./fixtures/software-blueprint.json', import.meta.url)));
const blueprint = () => ({ ...structuredClone(fixture), opencode: { enabled: true } });
const temporary = () => mkdtemp(path.join(os.tmpdir(), 'paf-opencode-test-'));
const policy = (rules, action, resource = '*') => rules.filter((r) => (r.action === '*' || r.action === action) && (r.resource === '*' || r.resource === resource)).at(-1)?.effect;

test('OpenCode is opt-in, schema-checked, deterministic and shares workflow contents', async () => {
  const legacy = buildArtifacts(fixture);
  assert.equal(legacy.artifacts.some((a) => a.relativePath.includes('opencode')), false);
  assert.deepEqual(buildArtifacts({ ...fixture, opencode: { enabled: false } }).artifacts.filter((a) => a.relativePath.includes('opencode')), []);
  const input = blueprint();
  input.project.capabilityPacks.push('browser-testing');
  const built = buildArtifacts(input);
  assert.deepEqual(buildArtifacts(input), built);
  for (const workflow of built.workflows) {
    const name = `${input.project.slug}-${workflow.id.replace(/^project-/, '')}`;
    assert.equal(built.artifacts.find((a) => a.relativePath === `.projectAgents/opencode/skills/${name}/SKILL.md`).content,
      built.artifacts.find((a) => a.relativePath === `.agents/skills/${name}/SKILL.md`).content);
  }
  const schema = JSON.parse(await readFile(new URL('../assets/project-blueprint.schema.json', import.meta.url)));
  const validate = new Ajv().compile(schema);
  assert.equal(validate(input), true);
  for (const opencode of [null, [], { enabled: 'yes' }, { agentModel: 'provider/model' }, { enabled: true, agentModel: 'v1-model' }, { enabled: true, tools: [] }]) {
    assert.throws(() => validateBlueprint({ ...fixture, opencode }));
    assert.equal(validate({ ...fixture, opencode }), false);
  }
  assert.doesNotThrow(() => validateBlueprint({ ...fixture, opencode: { enabled: true, agentModel: 'provider/model#high' } }));
});

test('OpenCode permissions deny undeclared actions and bound delegation, shell and writes', () => {
  const input = blueprint();
  const built = buildArtifacts(input);
  for (const agent of built.agents) {
    const rules = permissionsForAgent(agent, input, built.agents);
    for (const action of ['webfetch', 'websearch', 'execute', 'external_directory', 'playwright_test_browser_click', 'skill']) assert.equal(policy(rules, action), 'deny');
    assert.equal(policy(rules, 'subagent', 'general'), 'deny');
    assert.equal(policy(rules, 'shell'), agent.sandboxMode !== 'read-only' && agent.capabilities.includes('shell') ? 'ask' : 'deny');
    assert.equal(policy(rules, 'edit'), agent.sandboxMode !== 'read-only' && agent.capabilities.includes('write') ? 'ask' : 'deny');
    for (const child of built.agents) assert.equal(policy(rules, 'subagent', `${input.project.slug}/${child.id}`), agent.allowedAgents.includes(child.id) ? 'allow' : 'deny');
  }
  const writable = { id: 'writer', sandboxMode: 'workspace-write', capabilities: ['write', 'shell'], allowedAgents: ['writer', 'reader'] };
  const reader = { id: 'reader', sandboxMode: 'read-only' };
  input.policies.delegation = 'read-only';
  const rules = permissionsForAgent(writable, input, [writable, reader]);
  assert.equal(policy(rules, 'subagent', `${input.project.slug}/writer`), 'deny');
  assert.equal(policy(rules, 'subagent', `${input.project.slug}/reader`), 'allow');
  input.policies.delegation = 'disabled';
  assert.equal(policy(permissionsForAgent(writable, input, [writable, reader]), 'subagent', `${input.project.slug}/reader`), 'deny');
});

test('generation is inactive; repeat/update/removal preserve seeds and activation; stale modifications conflict', async () => {
  const root = await temporary();
  const input = blueprint();
  const dry = await generateKit({ root, blueprint: input });
  assert.equal(dry.adapters.opencode.enabled, true);
  assert.deepEqual(await readdir(root), []);
  await generateKit({ root, blueprint: input, write: true });
  await assert.rejects(access(path.join(root, '.opencode')));
  const activation = path.join(root, '.projectAgents/activation/opencode');
  const projectPlugin = (await import(pathToFileURL(path.join(activation, 'index.mjs')))).default;
  assert.equal(typeof projectPlugin.setup, 'function');
  const commands = new Map();
  let attached;
  await projectPlugin.setup({
    app: { version: '2.4.1' },
    skill: { transform: async (fn) => fn({ get: () => undefined, add: () => {} }) },
    command: { transform: async (fn) => fn({ add: (command) => commands.set(command.name, command) }) },
    session: { get: async () => ({ location: { directory: root } }), hook: async () => {}, prompt: async (prompt) => { attached = prompt.skills; } },
  });
  for (const suffix of ['help', 'status', 'learn']) {
    const id = `${input.project.slug}-${suffix}`;
    await commands.get(id).execute({ sessionID: 'project', prompt: { text: 'user input' }, delivery: 'queue' });
    assert.deepEqual(attached, [{ id }]);
  }
  const second = await planGeneration({ root, blueprint: input });
  assert.equal(second.changes.every((c) => c.action === 'unchanged'), true);
  const memory = path.join(root, '.projectAgents/memory/MEMORY.md');
  await writeFile(memory, 'User memory\n');
  const evidence = path.join(root, '.projectAgents/testing/specifications/user.feature');
  await mkdir(path.dirname(evidence), { recursive: true });
  await writeFile(evidence, 'project specification');
  await bootstrap({ configDirectory: path.join(root, '.opencode'), pluginDirectory: activation,
    agents: { namespace: input.project.slug, source: path.join(root, '.projectAgents/opencode/agents') }, write: true });
  const configBefore = await readFile(path.join(root, '.opencode/opencode.jsonc'), 'utf8');
  input.opencode.agentModel = 'provider/model';
  await generateKit({ root, blueprint: input, write: true });
  assert.equal(await readFile(path.join(root, '.opencode/opencode.jsonc'), 'utf8'), configBefore);
  assert.equal((await validateKit(root)).valid, true);
  const statePath = path.join(root, '.projectAgents/generation-state.json');
  const stateBefore = await readFile(statePath, 'utf8');
  const state = JSON.parse(stateBefore);
  state.files = state.files.filter((item) => item.path !== '.projectAgents/opencode/runtime.mjs');
  await writeFile(statePath, JSON.stringify(state));
  assert.ok((await validateKit(root)).invalid.some((item) => item.path === '.projectAgents/opencode/runtime.mjs' && item.status === 'untracked'));
  await writeFile(statePath, stateBefore);
  const runtime = path.join(root, '.projectAgents/opencode/runtime.mjs');
  const original = await readFile(runtime, 'utf8');
  await writeFile(runtime, original + '// user change\n');
  delete input.opencode;
  assert.ok((await planGeneration({ root, blueprint: input })).changes.some((c) => c.relativePath.endsWith('/runtime.mjs') && c.action === 'conflict'));
  await assert.rejects(generateKit({ root, blueprint: input, write: true }), /conflicts/);
  await writeFile(runtime, original);
  await generateKit({ root, blueprint: input, write: true });
  assert.equal(await readFile(memory, 'utf8'), 'User memory\n');
  assert.equal(await readFile(evidence, 'utf8'), 'project specification');
  assert.equal(await readFile(path.join(root, '.opencode/opencode.jsonc'), 'utf8'), configBefore);
  await projectPlugin.setup({}); // Removed runtime leaves the preserved activation bridge inert.
  assert.equal((await validateKit(root)).valid, true);
});

test('bootstrap preserves JSONC and unrelated entries, is idempotent, rejects conflicts before writes', async () => {
  const source = '{\n// user settings\n"model":"vendor/model", "plugins": ["foreign", /* retain */], "mcp": {"servers":{}},\n}\n';
  const activated = editPlugins(source, '/factory/opencode');
  assert.ok(activated.includes('// user settings'));
  assert.ok(activated.includes('/* retain */'));
  assert.equal(editPlugins(activated, '/factory/opencode'), activated);
  const removed = editPlugins(activated, '/factory/opencode', true);
  assert.deepEqual(parseJsonc(removed).value, parseJsonc(source).value);
  assert.ok(removed.includes('/* retain */'));
  const nested = '{"plugins":[{"package":"foreign","options":{"value":"/x"}},"/x"]}';
  assert.deepEqual(parseJsonc(editPlugins(nested, '/x', true)).value.plugins, [{ package: 'foreign', options: { value: '/x' } }]);
  assert.deepEqual(parseJsonc(editPlugins('{"\\u0070lugins":[]}', '/x')).value.plugins, ['/x']);
  assert.equal(editPlugins('{"plugins":["./plugin"]}', '/root/plugin', false, '/root'), '{"plugins":["./plugin"]}');
  for (const bad of ['{"plugins":{},}', '{"plugin":[]}', '{"plugins":[],"plugins":[]}', '{"plugins":["/x","/x"]}', '{"plugins":[{"package":"/x","options":{}}]}']) assert.throws(() => editPlugins(bad, '/x'));
  const root = await temporary();
  const directory = path.join(root, '.opencode');
  await mkdir(directory);
  await writeFile(path.join(directory, 'opencode.jsonc'), source);
  const options = { configDirectory: directory, pluginDirectory: '/factory/opencode', agents: { namespace: 'example', source: path.join(root, 'runtime/agents') } };
  await bootstrap(options);
  assert.equal(await readFile(path.join(directory, 'opencode.jsonc'), 'utf8'), source);
  await writeFile(path.join(root, 'opencode.jsonc'), '{"agents":{"example/project-scout":{"permissions":[]}}}');
  await assert.rejects(bootstrap({ ...options, write: true }), /configuration conflicts/);
  await writeFile(path.join(root, 'opencode.jsonc'), '{"commands":{"example-help":{"template":"foreign"}}}');
  await assert.rejects(bootstrap({ ...options, write: true }), /configuration conflicts/);
  await writeFile(path.join(root, 'opencode.jsonc'), '{}');
  await mkdir(path.join(directory, 'agents/example'), { recursive: true });
  await assert.rejects(bootstrap({ ...options, write: true }), /conflict/);
  assert.equal(await readFile(path.join(directory, 'opencode.jsonc'), 'utf8'), source);
  await writeFile(path.join(directory, 'opencode.json'), '{}');
  await assert.rejects(bootstrap(options), /Both JSON and JSONC/);
  const other = await temporary();
  const link = path.join(other, 'link');
  await symlink(directory, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(bootstrap({ ...options, configDirectory: link }), /Symlink/);
});

test('agent-directory activation is repeatable and removes only its owned link', async () => {
  const root = await temporary();
  const configDirectory = path.join(root, '.opencode');
  const source = path.join(root, 'kit with spaces é', 'agents');
  const options = { configDirectory, pluginDirectory: path.join(root, 'plugin'),
    agents: { namespace: 'example', source }, write: true };
  await mkdir(source, { recursive: true });
  const { links: [link], config } = await bootstrap(options);
  assert.equal(link.action, 'create');
  assert.equal(await realpath(link.path), await realpath(source));
  assert.equal((await bootstrap(options)).links[0].action, 'unchanged');

  await rm(source, { recursive: true });
  assert.equal((await bootstrap({ ...options, disable: true })).links[0].action, 'delete');
  await assert.rejects(lstat(link.path), { code: 'ENOENT' });
  assert.deepEqual(parseJsonc(await readFile(config, 'utf8')).value.plugins, []);

  const foreign = await temporary();
  await symlink(foreign, link.path, process.platform === 'win32' ? 'junction' : 'dir');
  const before = await readFile(config, 'utf8');
  await assert.rejects(bootstrap(options), /Agent activation conflict/);
  await assert.rejects(bootstrap({ ...options, disable: true }), /Agent activation conflict/);
  assert.equal(await readFile(config, 'utf8'), before);
  assert.equal(await realpath(link.path), await realpath(foreign));
});

test('runtime attaches the matching skill, preserves prompt attachments and isolates every session', async () => {
  const root = await temporary();
  await mkdir(path.join(root, 'packages/client'), { recursive: true });
  await mkdir(path.join(root, 'nested/.git'), { recursive: true });
  const outside = await temporary();
  await symlink(outside, path.join(root, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(path.join(root, 'rules.md'), 'Project rules');
  await writeFile(path.join(root, 'memory.md'), 'Durable memory');
  await writeFile(path.join(root, 'SKILL.md'), '---\nname: example-help\ndescription: Help\n---\nHelp content');
  const commands = [];
  const registered = [];
  const sessions = new Map([['inside', root], ['nested-dir', path.join(root, 'packages/client')], ['foreign', outside], ['nested-project', path.join(root, 'nested')], ['symlink', path.join(root, 'external')]]);
  let hook;
  let prompt;
  const ctx = { app: { version: '2.4.1' }, location: { directory: outside },
    skill: { transform: async (fn) => fn({ get: () => undefined, add: (s) => registered.push(s) }) },
    command: { transform: async (fn) => fn({ add: (c) => commands.push(c) }) },
    session: { get: async ({ sessionID }) => ({ location: { directory: sessions.get(sessionID) } }),
      hook: async (name, fn) => { assert.equal(name, 'context'); hook = fn; },
      prompt: async (input) => { prompt = input; } },
  };
  await createPlugin({ id: 'example', root, skills: [{ id: 'example-help', description: 'Help', path: path.join(root, 'SKILL.md') }], contextFiles: ['rules.md', 'memory.md'], learn: 'example-learn' }).setup(ctx);
  assert.equal(registered[0].content, 'Help content');
  await commands[0].execute({ sessionID: 'inside', prompt: { text: 'details', files: [{ uri: 'file:///a' }], skills: [{ id: 'other' }] }, delivery: 'queue' });
  assert.deepEqual(prompt.skills, [{ id: 'other' }, { id: 'example-help' }]);
  assert.equal(prompt.files[0].uri, 'file:///a');
  assert.equal(prompt.delivery, 'queue');
  assert.equal(prompt.text, 'details');
  for (const sessionID of sessions.keys()) {
    const event = { sessionID, system: [] };
    await hook(event);
    assert.equal(event.system.length, ['inside', 'nested-dir'].includes(sessionID) ? 1 : 0);
    if (event.system.length) assert.match(event.system[0].text, /Project rules[\s\S]*Durable memory[\s\S]*example-learn/);
  }
  await assert.rejects(commands[0].execute({ sessionID: 'foreign', prompt: {}, delivery: 'queue' }), /another project/);
  await assert.rejects(createPlugin({ id: 'v1', skills: [] }).setup({ app: { version: '1.9.0' } }), /V2/);
});

test('factory retains original skill source paths and browser audit reports V2 configuration presence', async () => {
  const factory = (await import('../opencode/index.mjs')).default;
  const skills = [];
  const commands = [];
  await factory.setup({ app: { version: '2.4.1' }, skill: { transform: async (fn) => fn({ get: () => undefined, add: (s) => skills.push(s) }) }, command: { transform: async (fn) => fn({ add: (c) => commands.push(c) }) } });
  assert.equal(skills.length, 4);
  assert.equal(commands.length, 4);
  for (const skill of skills) assert.ok(skill.path.endsWith(path.sep + path.join('skills', skill.id, 'SKILL.md')));
  const root = await temporary();
  await writeFile(path.join(root, 'opencode.jsonc'), '// do not execute\n{}');
  const audit = await auditInfrastructure(root);
  assert.deepEqual(audit.integrations.opencode.configs, ['opencode.jsonc']);
});
