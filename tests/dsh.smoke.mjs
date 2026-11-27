// Opt-in native registry/CLI smoke. Install dsh separately into a disposable prefix.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile, mkdir, symlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { generateKit } from '../scripts/project-agents.mjs';
import { bootstrap } from '../scripts/dsh/bootstrap.mjs';
import { BASELINE } from '../scripts/dsh/runtime.mjs';

if (!process.env.DSH_NODE_MODULES) throw new Error('Set DSH_NODE_MODULES to an isolated installation containing @deepseek-ai/dsh');
const require = createRequire(path.join(path.resolve(process.env.DSH_NODE_MODULES), '../package.json'));
const load = async (name) => import(pathToFileURL(require.resolve(name)));
const manifest = JSON.parse(await readFile(require.resolve('@deepseek-ai/dsh/package.json'), 'utf8'));
assert.equal(manifest.version, BASELINE, 'Native smoke requires the pinned dsh baseline');
const [major, minor, patch] = process.versions.node.split('.').map(Number);
assert.ok((major === 24 && (minor > 22 || (minor === 22 && patch >= 3))) || major > 26 || (major === 26 && (minor > 13 || (minor === 13 && patch >= 1))), 'Use Node ^24.22.3 or >=26.13.1');

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'paf-dsh-smoke-')));
const project = path.join(root, 'project');
const neighbor = path.join(root, 'neighbor');
await mkdir(project); await mkdir(neighbor);
await mkdir(path.join(project, 'subdir'));
await mkdir(path.join(project, 'nested/.git'), { recursive: true });
await symlink(neighbor, path.join(project, 'escape'));
const blueprint = JSON.parse(await readFile(new URL('./fixtures/software-blueprint.json', import.meta.url)));
blueprint.dsh = { enabled: true };
await generateKit({ root: project, blueprint, write: true });
const { Context } = await load('@deepseek-ai/cordis');
const ctx = new Context();
ctx.baseUrl = pathToFileURL(root + path.sep).href;
const checks = [];
try {
  for (const name of ['@deepseek-ai/cordis-plugin-loader', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-session',
    '@deepseek-ai/dsh-session-projection', '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-tools',
    '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-skill', '@deepseek-ai/dsh-fs-local', '@deepseek-ai/dsh-working-directory']) {
    await ctx.plugin((await load(name)).default);
  }
  await ctx.plugin(await load('@deepseek-ai/dsh-tool-executor-native'));
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-loop')).default, { agents: [] });
  const factory = await import('../dsh/index.mjs');
  const factoryFiber = await ctx.plugin(factory);
  const factorySkills = await ctx.skills.list({ cwd: neighbor });
  assert.ok(factorySkills.some((skill) => skill.name === 'project-agents-init'));
  const loadedFactory = await ctx.skills.get('project-agents-init', { cwd: neighbor });
  assert.match(loadedFactory.resourceBase.path, /skills\/project-agents-init$/);
  checks.push('native Factory discovery and original CLI resource base');

  const bridgePath = path.join(project, '.projectAgents/activation/dsh/index.mjs');
  const bridge = await import(pathToFileURL(bridgePath));
  const kitFiber = await ctx.plugin(bridge);
  const help = `${blueprint.project.slug}-help`;
  for (const suffix of ['help', 'status', 'learn']) {
    assert.ok((await ctx.skills.get(`${blueprint.project.slug}-${suffix}`, { cwd: project })).content.length);
  }
  assert.ok((await ctx.skills.list({ cwd: path.join(project, 'subdir') })).some((skill) => skill.name === help));
  for (const directory of [neighbor, path.join(project, 'nested'), path.join(project, 'escape')]) {
    assert.equal((await ctx.skills.list({ cwd: directory })).some((skill) => skill.name === help), false);
  }
  checks.push('native help/status/learn discovery; nested, neighboring and symlink isolation');
  const delegateTool = `${blueprint.project.slug.replaceAll('-', '_')}_project_kit_delegate`;
  assert.equal(ctx.tools.get(delegateTool), undefined);
  checks.push('base composition keeps skills/context available without native delegation services');
  await ctx.plugin((await load('@deepseek-ai/dsh-agent-preset-registry')).default, { default: 'standard' });
  await ctx.plugin({ inject: ['agentPresets'], async* apply(native) { yield await native.agentPresets.register({ id: 'standard', plugins: [] }); } });
  await ctx.plugin((await load('@deepseek-ai/dsh-subagent')).default);
  await ctx.plugin(await load('@deepseek-ai/dsh-subagent-spawn-in-process'), { providerName: 'spawn' });

  // Real sessions and scoped tools; no model is invoked.
  let reads = 0;
  let writes = 0;
  const tool = (name, execute) => ({ name, description: name, parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => { execute(); return name; } });
  ctx.tools.register(tool('read', () => { reads++; }));
  ctx.tools.register(tool('write', () => { writes++; }));
  const presets = await ctx.agentPresets.list();
  const roleId = `${blueprint.project.slug}-project-kit/project-scout`;
  assert.ok(presets.some((preset) => preset.id === roleId && !preset.broken), JSON.stringify(presets));
  const handle = await ctx.agents.create({ sessionId: 'dsh-smoke-scout', meta: { cwd: project },
    setup: async (agentCtx) => { await ctx.agentPresets.mount(agentCtx, roleId); } });
  const agent = handle.agent;
  const run = async (name) => (await ctx.tools.execute({ agent, signal: new AbortController().signal,
    calls: [{ type: 'tool-call', id: `smoke-${name}`, name, arguments: '{}' }] })).results[0].result;
  await run('read');
  assert.equal(reads, 1);
  await run('write');
  assert.equal(writes, 0);
  // Scoped registrations bypass native masks, so our monotonic guard must still deny them.
  agent.ctx.tools.register(tool('late_write', () => { writes++; }));
  await run('late_write');
  assert.equal(writes, 0);
  const assembled = await ctx.systemPrompt.assemble({ agent, session: agent.session, scope: agent });
  assert.ok(assembled.contexts.some((part) => part.name.endsWith(':project') && part.text.includes('Project memory index')));
  assert.ok(assembled.sections.some((part) => part.name.endsWith(':role') && part.text.includes('Do not modify files')));
  const independent = await ctx.agents.create({ sessionId: 'dsh-smoke-neighbor', meta: { cwd: neighbor } });
  const other = await ctx.systemPrompt.assemble({ agent: independent.agent, session: independent.agent.session, scope: independent.agent });
  assert.equal(other.contexts.some((part) => part.name.endsWith(':project') && part.text.trim()), false);
  await independent.dispose(); await handle.dispose();
  const writer = await ctx.agents.create({ sessionId: 'dsh-smoke-writer', meta: { cwd: project },
    setup: async (agentCtx) => { await ctx.agentPresets.mount(agentCtx, `${blueprint.project.slug}-project-kit/document-specialist`); } });
  const deniedWrite = await ctx.tools.execute({ agent: writer.agent, signal: new AbortController().signal,
    calls: [{ type: 'tool-call', id: 'writer-approval', name: 'write', arguments: '{}' }] });
  assert.equal(writes, 0, 'A writable role cannot bypass a missing native approval answerer');
  assert.ok(deniedWrite.results[0].result.error);
  await writer.dispose();
  checks.push('native role presets, effective-session context, read-only execution and late-tool denial');

  // The native launcher resolves the actual --patch overlay without starting a model/server.
  const overlay = await bootstrap({ directory: path.join(project, '.dsh'), plugin: bridgePath, id: 'smoke-project', write: true });
  const cli = path.join(path.dirname(require.resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js');
  const home = path.join(root, 'home'); await mkdir(home);
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'web', '--dump-config', '--patch', overlay.path], {
    env: { PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`, HOME: home, DSH_HOME: home, DSH_AGENTS_HOME: path.join(home, 'agents') },
    cwd: project, timeout: 30000, maxBuffer: 16 * 1024 * 1024,
  });
  assert.ok(stdout.includes(bridgePath));
  await writeFile(path.join(root, 'dump-config.txt'), stdout);
  checks.push('native dsh web --dump-config accepts the generated overlay');

  await kitFiber.dispose();
  assert.equal((await ctx.skills.list({ cwd: project })).some((skill) => skill.name === help), false);
  assert.equal((await ctx.agentPresets.list()).some((preset) => preset.id === roleId), false);
  delete blueprint.dsh;
  await generateKit({ root: project, blueprint, write: true });
  const inert = await ctx.plugin(bridge);
  assert.equal((await ctx.skills.list({ cwd: project })).some((skill) => skill.name === help), false);
  await inert.dispose();
  await bootstrap({ directory: path.join(project, '.dsh'), plugin: bridgePath, id: 'smoke-project', write: true, disable: true });
  await factoryFiber.dispose();
  assert.equal((await ctx.skills.list({ cwd: project })).some((skill) => skill.name === 'project-agents-init'), false);
  checks.push('native unload removes registrations; removed runtime leaves inert bridge; explicit disconnect');
  const report = { baseline: BASELINE, node: process.version, checks, evidence: root, model: 'not-run', mcp: 'not-run' };
  await writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} finally { await ctx.fiber.dispose(); }
