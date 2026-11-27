import { readFileSync } from 'node:fs';
import { BASELINE, allowedTools } from './runtime.mjs';

const json = (value) => JSON.stringify(value, null, 2) + '\n';
export function dshArtifacts({ blueprint, agents, skills }) {
  if (!blueprint.dsh?.enabled) return [];
  const base = '.projectAgents/dsh';
  const activation = '.projectAgents/activation/dsh';
  const id = `${blueprint.project.slug}-project-kit`;
  const item = (relativePath, content, ownership = 'managed') => ({ relativePath, content, ownership });
  const roles = agents.map((agent) => ({ ...agent, allowedAgents: blueprint.policies.delegation === 'disabled' ? []
    : agent.allowedAgents.filter((id) => blueprint.policies.delegation !== 'read-only' || agents.find((child) => child.id === id)?.sandboxMode === 'read-only') }));
  // A disabled delegation policy removes even the root delegation tool.
  const delegates = blueprint.policies.delegation === 'disabled' ? [] : roles;
  const artifacts = [
    item(`${base}/runtime.mjs`, readFileSync(new URL('./runtime.mjs', import.meta.url), 'utf8')),
    item(`${base}/skills.json`, json(skills.map(({ id, description }) => ({ id, description, path: `skills/${id}/SKILL.md` })))),
    item(`${base}/agents.json`, json(roles.map((agent) => ({ ...agent, tools: allowedTools(agent, `${id.replaceAll('-', '_')}_delegate`) })))),
    item(`${base}/index.mjs`, `import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createPlugin } from './runtime.mjs';
const skills = JSON.parse(readFileSync(new URL('./skills.json', import.meta.url), 'utf8'));
const agents = JSON.parse(readFileSync(new URL('./agents.json', import.meta.url), 'utf8'));
const plugin = createPlugin({ id: ${JSON.stringify(id)}, root: fileURLToPath(new URL('../../', import.meta.url)),
  skills: skills.map((skill) => ({ ...skill, path: fileURLToPath(new URL(skill.path, import.meta.url)) })),
  contextFiles: ['.projectAgents/AGENTS.md', '.projectAgents/docs/working-rules.md', '.projectAgents/context/project-intelligence/navigation.md', '.projectAgents/memory/MEMORY.md'],
  learn: ${JSON.stringify(`${blueprint.project.slug}-learn`)}, agents: ${delegates.length ? 'agents' : '[]'},
  rootAllowedAgents: ${json(roles.filter((agent) => blueprint.policies.delegation !== 'read-only' || agent.sandboxMode === 'read-only').map((agent) => agent.id)).trim()},
  roleEntry: (role) => fileURLToPath(new URL(\`./roles/\${role}.mjs\`, import.meta.url)),
});
export const { name, inject, apply } = plugin;
`),
    item(`${activation}/package.json`, json({ name: `${blueprint.project.slug}-dsh-activation`, version: '0.1.0', type: 'module', main: './index.mjs',
      engines: { dsh: BASELINE }, dsh: { bundle: { patch: './cordis.patch.yml' } } }), 'seed'),
    item(`${activation}/cordis.patch.yml`, json([{ insert: [{ id, name: './index.mjs' }] }]), 'seed'),
    item(`${activation}/index.mjs`, `import { access } from 'node:fs/promises';
export const name = ${JSON.stringify(id)};
export const inject = ['skills', 'systemPrompt', 'workingDirectory', 'tools'];
export async function apply(ctx) {
  const url = new URL('../../dsh/index.mjs', import.meta.url);
  try { await access(url); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  return (await import(url.href)).apply(ctx);
}
`, 'seed'),
    item(`${activation}/bootstrap-helper.mjs`, readFileSync(new URL('./bootstrap.mjs', import.meta.url), 'utf8'), 'seed'),
    item(`${activation}/bootstrap.mjs`, `import { fileURLToPath } from 'node:url';
import { bootstrap, bootstrapFlags } from './bootstrap-helper.mjs';
try {
  const result = await bootstrap({ directory: fileURLToPath(new URL('../../../.dsh', import.meta.url)),
    plugin: fileURLToPath(new URL('./index.mjs', import.meta.url)), id: ${JSON.stringify(id)}, ...bootstrapFlags(process.argv.slice(2)) });
  process.stdout.write(JSON.stringify(result, null, 2) + '\\n');
} catch (error) { process.stderr.write(error.message + '\\n'); process.exitCode = 1; }
`, 'seed'),
  ];
  for (const skill of skills) artifacts.push(item(`${base}/skills/${skill.id}/SKILL.md`, skill.content));
  for (const agent of roles) artifacts.push(item(`${base}/roles/${agent.id}.mjs`, `import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createRole } from '../runtime.mjs';
const agents = JSON.parse(readFileSync(new URL('../agents.json', import.meta.url), 'utf8'));
const role = createRole({ id: ${JSON.stringify(id)}, root: fileURLToPath(new URL('../../../', import.meta.url)), agent: agents.find((agent) => agent.id === ${JSON.stringify(agent.id)}) });
export const { name, inject, apply } = role;
`));
  return artifacts;
}
