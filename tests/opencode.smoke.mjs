// Model-free native discovery smoke. Does not prove conversational or MCP execution.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKit } from '../scripts/project-agents.mjs';

const factoryRoot = fileURLToPath(new URL('../', import.meta.url));
const temporary = await mkdtemp(path.join(os.tmpdir(), 'paf-opencode-smoke-'));
const root = path.join(temporary, 'project');
await mkdir(root);
const env = { ...process.env, XDG_DATA_HOME: path.join(temporary, 'data'), XDG_CONFIG_HOME: path.join(temporary, 'config'), XDG_CACHE_HOME: path.join(temporary, 'cache'), XDG_STATE_HOME: path.join(temporary, 'state') };
const run = (script, args = []) => {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return JSON.parse(result.stdout);
};
const version = spawnSync('opencode', ['--version'], { env, encoding: 'utf8' });
assert.match(version.stdout, /v2\.4\.1\b/);
run(path.join(factoryRoot, 'scripts/opencode-plugin-init.mjs'), ['--check']);
run(path.join(factoryRoot, 'scripts/opencode-plugin-init.mjs'), ['--write']);
const blueprint = JSON.parse(await readFile(new URL('./fixtures/software-blueprint.json', import.meta.url)));
blueprint.opencode = { enabled: true };
await generateKit({ root, blueprint, write: true });
const activation = path.join(root, '.projectAgents/activation/opencode/bootstrap.mjs');
run(activation, ['--check']);
run(activation, ['--write']);
await mkdir(path.join(root, 'packages/client'), { recursive: true });

const server = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', '0'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
server.stdout.on('data', (chunk) => { logs += chunk; });
server.stderr.on('data', (chunk) => { logs += chunk; });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  let url;
  for (let attempt = 0; attempt < 150; attempt++) {
    url = logs.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (url || server.exitCode !== null) break;
    await delay(100);
  }
  const redactedLogs = () => logs.replace(/server password \S+/g, 'server password [redacted]');
  assert.ok(url, redactedLogs());
  const password = logs.match(/server password (\S+)/)?.[1];
  assert.ok(password, 'Missing isolated server credential');
  const get = async (route, directory = root) => {
    const response = await fetch(`${url}/api/${route}?location[directory]=${encodeURIComponent(directory)}`, { headers: { Authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') } });
    const body = await response.text();
    assert.equal(response.status, 200, body + '\n' + redactedLogs());
    return JSON.parse(body);
  };
  let plugins;
  for (let attempt = 0; attempt < 100; attempt++) {
    plugins = await get('plugin');
    if (['project-agent-factory', `${blueprint.project.slug}-activation`].every((id) => plugins.data?.some((plugin) => plugin.id === id && plugin.state.status === 'active'))) break;
    await delay(100);
  }
  const config = await get('config');
  const skills = await get('skill');
  const agents = await get('agent');
  const commands = await get('command');
  await writeFile(path.join(temporary, 'discovery.json'), JSON.stringify({ config, plugins, skills, agents, commands }, null, 2));
  const serialized = JSON.stringify({ plugins, skills, agents, commands });
  for (const id of ['project-agent-factory', `${blueprint.project.slug}-activation`]) assert.equal(plugins.data.find((p) => p.id === id)?.state.status, 'active');
  for (const id of ['project-agents-init', 'project-agents-update', `${blueprint.project.slug}-help`, `${blueprint.project.slug}-status`, `${blueprint.project.slug}-learn`, `${blueprint.project.slug}/project-scout`]) assert.ok(serialized.includes(id), `Missing ${id}: ${JSON.stringify({ config, plugins, commands })}\n${redactedLogs()}`);
  let nestedCommands;
  for (let attempt = 0; attempt < 100; attempt++) {
    nestedCommands = await get('command', path.join(root, 'packages/client'));
    if (JSON.stringify(nestedCommands).includes(`${blueprint.project.slug}-help`)) break;
    await delay(100);
  }
  assert.ok(JSON.stringify(nestedCommands).includes(`${blueprint.project.slug}-help`));
  assert.ok(!JSON.stringify(await get('command', temporary)).includes(`${blueprint.project.slug}-help`));
  delete blueprint.opencode;
  await generateKit({ root, blueprint, write: true });
  const reloaded = await fetch(`${url}/api/location/reload`, { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64') } });
  assert.equal(reloaded.status, 204, await reloaded.text());
  for (let attempt = 0; attempt < 100; attempt++) {
    const current = await get('plugin');
    if (current.data?.some((p) => p.id === `${blueprint.project.slug}-activation` && p.state.status === 'active')) break;
    await delay(100);
  }
  assert.ok(!JSON.stringify(await get('command')).includes(`${blueprint.project.slug}-help`));
  assert.ok(!JSON.stringify(await get('agent')).includes(`${blueprint.project.slug}/project-scout`));
  run(activation, ['--disable', '--check']);
  run(activation, ['--disable', '--write']);
  console.log(JSON.stringify({ version: version.stdout.trim(), temporary, nativeDiscovery: 'passed', removalAndDisconnect: 'passed', commands: 'help/status/learn registered; skill attachment behavior covered by regression tests', modelExecution: 'not run', mcpExecution: 'not run' }, null, 2));
} finally {
  server.kill('SIGTERM');
  await new Promise((resolve) => { if (server.exitCode !== null) resolve(); else server.once('exit', resolve); });
  await writeFile(path.join(temporary, 'server.log'), logs.replace(/server password \S+/g, 'server password [redacted]'));
}
