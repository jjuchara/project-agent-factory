import { readFileSync } from 'node:fs';

const json = (value) => JSON.stringify(value, null, 2) + '\n';
const helper = (name) => readFileSync(new URL(`./${name}.mjs`, import.meta.url), 'utf8');
export const agentId = (blueprint, id) => `${blueprint.project.slug}/${id}`;

export function permissionsForAgent(agent, blueprint, agents) {
  const rules = [{ action: '*', resource: '*', effect: 'deny' }];
  const allow = (action, resource = '*', effect = 'allow') => rules.push({ action, resource, effect });
  if (agent.capabilities.includes('read')) allow('read');
  if (agent.capabilities.includes('search')) { allow('glob'); allow('grep'); }
  const readOnly = agent.sandboxMode === 'read-only';
  if (!readOnly && agent.capabilities.includes('write')) allow('edit', '*', 'ask');
  if (!readOnly && agent.capabilities.includes('shell')) allow('shell', '*', 'ask');
  if (blueprint.policies.delegation !== 'disabled') {
    for (const id of agent.allowedAgents) {
      const child = agents.find((item) => item.id === id);
      if (child && (blueprint.policies.delegation !== 'read-only' || child.sandboxMode === 'read-only')) {
        allow('subagent', agentId(blueprint, id));
      }
    }
  }
  return rules;
}

export function opencodeArtifacts({ blueprint, agents, skills }) {
  if (!blueprint.opencode?.enabled) return [];
  const base = '.projectAgents/opencode';
  const activation = '.projectAgents/activation/opencode';
  const artifact = (relativePath, content, ownership = 'managed') => ({ relativePath, content, ownership });
  const catalog = skills.map(({ id, description }) => ({ id, description, path: `skills/${id}/SKILL.md` }));
  const artifacts = [
    artifact(`${base}/package.json`, json({ name: `${blueprint.project.slug}-opencode`, version: '0.1.0', type: 'module', exports: { '.': './index.mjs' } })),
    artifact(`${base}/skills.json`, json(catalog)),
    artifact(`${base}/runtime.mjs`, helper('runtime')),
    artifact(`${base}/index.mjs`, `import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createPlugin } from './runtime.mjs';
const skills = JSON.parse(await readFile(new URL('./skills.json', import.meta.url), 'utf8'));
export default createPlugin({
  id: ${JSON.stringify(`${blueprint.project.slug}-project-kit`)},
  root: fileURLToPath(new URL('../../', import.meta.url)),
  skills: skills.map((skill) => ({ ...skill, path: fileURLToPath(new URL(skill.path, import.meta.url)) })),
  contextFiles: ['.projectAgents/AGENTS.md', '.projectAgents/docs/working-rules.md', '.projectAgents/context/project-intelligence/navigation.md', '.projectAgents/memory/MEMORY.md'],
  learn: ${JSON.stringify(`${blueprint.project.slug}-learn`)},
});
`),
    // Activation is project-owned and is deliberately not removed with the managed adapter.
    artifact(`${activation}/package.json`, json({ name: `${blueprint.project.slug}-opencode-activation`, version: '0.1.0', type: 'module', exports: { '.': './index.mjs' } }), 'seed'),
    artifact(`${activation}/index.mjs`, `import { access } from 'node:fs/promises';
export default {
  id: ${JSON.stringify(`${blueprint.project.slug}-activation`)},
  async setup(ctx) {
    const url = new URL('../../opencode/index.mjs', import.meta.url);
    try { await access(url); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    return (await import(url.href)).default.setup(ctx);
  },
};
`, 'seed'),
    artifact(`${activation}/bootstrap-helper.mjs`, helper('bootstrap'), 'seed'),
    artifact(`${activation}/bootstrap.mjs`, `import { fileURLToPath } from 'node:url';
import { bootstrap, bootstrapFlags } from './bootstrap-helper.mjs';
try {
  const result = await bootstrap({
    configDirectory: fileURLToPath(new URL('../../../.opencode', import.meta.url)),
    pluginDirectory: fileURLToPath(new URL('./', import.meta.url)),
    agents: { namespace: ${JSON.stringify(blueprint.project.slug)}, source: fileURLToPath(new URL('../../opencode/agents', import.meta.url)) },
    ...bootstrapFlags(process.argv.slice(2)),
  });
  process.stdout.write(JSON.stringify(result, null, 2) + '\\n');
} catch (error) { process.stderr.write(error.message + '\\n'); process.exitCode = 1; }
`, 'seed'),
  ];
  for (const skill of skills) artifacts.push(artifact(`${base}/skills/${skill.id}/SKILL.md`, skill.content));
  for (const agent of agents) {
    const config = {
      description: agent.description,
      mode: 'subagent',
      ...(blueprint.opencode.agentModel ? { model: blueprint.opencode.agentModel } : {}),
      permissions: permissionsForAgent(agent, blueprint, agents),
    };
    artifacts.push(artifact(`${base}/agents/${agent.id}.md`, `---\n${Object.entries(config).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n')}\n---\n\n${agent.body}\n\nOpenCode permissions are tool policy, not an OS sandbox. Return results to the parent within the assigned scope.\n`));
  }
  return artifacts;
}
