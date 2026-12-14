import { join } from 'node:path'

type Workflow = { name: string, description: string, body: string }

export function dshActivationFiles(root: string, bindings: string, slug: string, workspaceId: string, workflows: Workflow[]) {
  const name = slug + '-helm'
  const bridge = join(root, '.dsh', name, 'index.mjs')
  const overlay = join(bindings, 'installs', 'dsh-' + workspaceId + '.patch.yml')
  const source = `import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const workflows = ${JSON.stringify(workflows)};
export const name = ${JSON.stringify(name)};
export const inject = ['skills'];

function owns(cwd) {
  try {
    const current = realpathSync(cwd);
    const suffix = relative(root, current);
    if (isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep)) return false;
    for (let cursor = current; cursor !== root; cursor = dirname(cursor)) {
      if (['.git', '.helm-project.json', '.projectAgents'].some(marker => existsSync(join(cursor, marker)))) return false;
    }
    return true;
  } catch { return false; }
}

export function apply(ctx) {
  const skills = workflows.map(({ name: id, description, body }) => {
    const path = fileURLToPath(new URL('./' + id + '/SKILL.md', import.meta.url));
    return {
      body,
      entry: { name: id, description, path, source: name, provider: name, rank: 100, locator: path,
        resourceBase: { kind: 'directory', path: dirname(path) },
        invocation: { modelInvocable: true, userInvocable: true } },
    };
  });
  ctx.skills.registerProvider(() => ({
    name,
    list({ cwd } = {}) { return owns(cwd) ? skills.map(({ entry }) => entry) : []; },
    get(candidate, { cwd } = {}) {
      if (!owns(cwd)) return;
      const skill = skills.find(({ entry }) => entry.locator === candidate.locator && entry.name === candidate.name);
      if (skill) return { ...skill.entry, content: skill.body };
    },
  }));
}
`
  return {
    launchArguments: ['web', '--patch', overlay],
    files: [
      { name: name + '-cordis', base: root, path: bridge, content: Buffer.from(source) },
      { name: name + '-overlay', base: bindings, path: overlay,
        content: Buffer.from(JSON.stringify([{ insert: [{ id: name, name: bridge }] }], null, 2) + '\n') },
    ],
  }
}
