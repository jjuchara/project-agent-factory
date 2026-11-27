import { readFileSync, realpathSync, existsSync } from 'node:fs';
import path from 'node:path';

export const BASELINE = '0.2.3-alpha.2';
const within = (root, target) => target === root || target.startsWith(root + path.sep);

// Always select the session's effective workspace; never fall back to the host cwd.
export function ownsDirectory(root, directory) {
  try {
    const canonical = realpathSync(directory);
    if (!within(root, canonical)) return false;
    for (let current = canonical; current !== root; current = path.dirname(current)) {
      if (existsSync(path.join(current, '.git')) || existsSync(path.join(current, '.projectAgents/project-profile.json'))) return false;
    }
    return true;
  } catch { return false; }
}

export function allowedTools(agent, delegateTool) {
  const tools = [];
  if (agent.capabilities.includes('read')) tools.push('read', 'read_image');
  if (agent.capabilities.includes('search')) tools.push('glob', 'grep');
  if (agent.sandboxMode !== 'read-only') {
    if (agent.capabilities.includes('write')) tools.push('write', 'edit', 'apply_patch');
    if (agent.capabilities.includes('shell')) tools.push('bash', 'pwsh');
  }
  if (delegateTool && agent.allowedAgents.length) tools.push(delegateTool);
  return tools;
}

const body = (source) => source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
const ownsAgent = (ctx, root, agent) => Boolean(agent?.session && ownsDirectory(root, ctx.workingDirectory.get(agent.session)));
const contextText = (root, files) => files.map((relative) => {
  const target = realpathSync(path.resolve(root, relative));
  if (!within(root, target)) throw new Error(`Context escapes project: ${relative}`);
  return `# ${relative}\n${readFileSync(target, 'utf8')}`;
}).join('\n\n');

// Dependency-free structural Cordis plugin. All registrations belong to its Fiber.
export function createPlugin({ id, root, skills, contextFiles = [], learn, agents = [], rootAllowedAgents = agents.map((agent) => agent.id), roleEntry }) {
  const canonicalRoot = root ? realpathSync(root) : null;
  const providerName = `${id}-skills`;
  const delegateTool = `${id.replaceAll('-', '_')}_delegate`;
  return {
    name: id,
    inject: ['skills', 'systemPrompt', 'workingDirectory', 'tools'],
    apply(ctx) {
      ctx.skills.registerProvider(() => ({
        name: providerName,
        list({ cwd } = {}) {
          if (canonicalRoot && !ownsDirectory(canonicalRoot, cwd)) return [];
          return skills.map((skill) => ({
            name: skill.id, description: skill.description, path: skill.path,
            resourceBase: { kind: 'directory', path: path.dirname(skill.path) },
            invocation: { modelInvocable: true, userInvocable: true },
            source: providerName, provider: providerName, rank: 250, locator: skill.path,
          }));
        },
        get(candidate, { cwd } = {}) {
          if (canonicalRoot && !ownsDirectory(canonicalRoot, cwd)) return undefined;
          if (!skills.some((skill) => skill.path === candidate.locator && skill.id === candidate.name)) throw new Error('Unknown project skill');
          return { ...candidate, content: body(readFileSync(candidate.locator, 'utf8')) };
        },
      }));
      if (!canonicalRoot) return;
      ctx.systemPrompt.context({
        name: `${id}:project`, order: 850, required: true, interpolate: false,
        text: ({ agent }) => ownsAgent(ctx, canonicalRoot, agent)
          ? contextText(canonicalRoot, contextFiles) + `\n\nAfter substantial work invoke /${learn} explicitly to review durable learning. No blocking completion hook is installed.` : '',
      });
      if (!agents.length) return;
      // Headless/base compositions need not mount these optional native services.
      ctx.inject(['agentPresets', 'subagents'], (native) => {
        native.tools.register({
          name: delegateTool,
          description: 'Delegate a bounded task to a named project role. Results return through native subagent completion notices.',
          parameters: { type: 'object', properties: {
            role: { type: 'string', enum: agents.map((agent) => agent.id) },
            prompt: { type: 'string' }, description: { type: 'string' },
          }, required: ['role', 'prompt', 'description'], additionalProperties: false },
          output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
          async execute(args, exec) {
            if (!ownsAgent(native, canonicalRoot, exec.agent)) throw new Error('Delegation belongs to another project');
            if (!args || !agents.some((agent) => agent.id === args.role)
              || typeof args.prompt !== 'string' || !args.prompt.trim()
              || typeof args.description !== 'string' || !args.description.trim()) throw new Error('Invalid project delegation');
            const parentId = native.agentPresets.composedPreset(exec.agent.ctx);
            const parent = agents.find((agent) => `${id}/${agent.id}` === parentId);
            if (parentId?.startsWith(`${id}/`) && !parent) throw new Error('Unknown project parent role');
            if (parent && !parent.allowedAgents.includes(args.role)) throw new Error('Role delegation is not allowed');
            if (!parent && !rootAllowedAgents.includes(args.role)) throw new Error('Root delegation is not allowed');
            const provider = native.subagents.getProvider('spawn');
            if (!provider?.capabilities.agentPreset || provider.inheritsParentContext) throw new Error('Native spawn with independent presets is required');
            const result = await native.subagents.startActivation({
              provider: 'spawn', label: args.description, prompt: [{ type: 'text', text: args.prompt }],
              parent: exec.agent, signal: exec.signal, delivery: 'parent', agentPreset: `${id}/${args.role}`,
            });
            return `Started ${args.role}: ${result.name}`;
          },
        }, { when: ({ agent }) => ownsAgent(native, canonicalRoot, agent) });
        native.effect(async function* () {
          for (const agent of agents) yield await native.agentPresets.register({
            id: `${id}/${agent.id}`, name: agent.id, description: agent.description,
            plugins: [{ name: roleEntry(agent.id) }],
          });
        });
      });
    },
  };
}

export function createRole({ id, root, agent }) {
  const canonicalRoot = realpathSync(root);
  const delegateTool = `${id.replaceAll('-', '_')}_delegate`;
  const allowed = new Set(allowedTools(agent, delegateTool));
  const writes = new Set(['write', 'edit', 'apply_patch', 'bash', 'pwsh']);
  return {
    name: `${id}-${agent.id}`,
    inject: ['tools', 'systemPrompt', 'workingDirectory'],
    apply(ctx) {
      // Only existing inherited names can be passed to the native restriction API.
      let signature;
      let release;
      const refresh = () => {
        const allow = ctx.tools.definitions().map((tool) => tool.name).filter((name) => allowed.has(name)).sort();
        const next = JSON.stringify(allow);
        if (next === signature) return;
        signature = next;
        const previous = release;
        release = ctx.tools.restrict({ allow });
        previous?.();
      };
      ctx.on('tools/change', refresh);
      refresh();
      // Monotonic guard also covers scoped tools added after this mask was installed.
      ctx.tools.guard((exec) => !ownsAgent(ctx, canonicalRoot, exec.agent) ? 'Project role is outside its workspace'
        : allowed.has(exec.name) ? undefined : `Tool ${exec.name} is not declared for ${agent.id}`);
      ctx.on('tools/pre-execute', async (exec, next) => {
        const decision = await next();
        if (decision.kind !== 'allow' || !writes.has(exec.name)) return decision;
        return { kind: 'ask', reason: `${agent.id} requests ${exec.name}` };
      });
      ctx.systemPrompt.section({
        name: `${id}:role`, order: 900, interpolate: false,
        text: ({ agent: caller }) => ownsAgent(ctx, canonicalRoot, caller) ? agent.body
          + '\nUse native project delegation for allowed roles. Tool policy is not an OS sandbox. Return findings to the parent within the assigned scope.' : '',
      });
    },
  };
}
