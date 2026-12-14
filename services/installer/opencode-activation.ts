import { join } from 'node:path'

type Workflow = { name: string, description: string, body: string }

export function opencodeActivationFiles(root: string, slug: string, workflows: Workflow[]) {
  const local = join(root, '.opencode')
  const commandsId = slug + '-helm-commands'
  const commandsDir = join(local, 'helm-' + slug + '-commands')
  const commands = `import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const workflows = ${JSON.stringify(workflows.map(({ name, description }) => ({ name, description })))};
export default {
  id: ${JSON.stringify(commandsId)},
  async setup(ctx) {
    if (!/^v?2[.]/.test(ctx.app.version)) throw new Error('OpenCode V2 is required');
    await ctx.command.transform(editor => {
      for (const { name, description } of workflows) {
        editor.add({ name, description, async execute({ sessionID, prompt, delivery }) {
          const session = await ctx.session.get({ sessionID });
          const cwd = realpathSync(session.location.directory);
          const suffix = relative(root, cwd);
          if (isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep)) {
            throw new Error('HeLm command belongs to another worktree');
          }
          for (let cursor = cwd; cursor !== root; cursor = dirname(cursor)) {
            if (['.git', '.helm-project.json', '.projectAgents'].some(marker => existsSync(join(cursor, marker)))) {
              throw new Error('HeLm command belongs to another project');
            }
          }
          await ctx.session.prompt({
            ...prompt, sessionID, delivery,
            skills: [...(prompt.skills ?? []).filter(skill => skill.id !== name), { id: name }],
          });
        } });
      }
    });
    await ctx.command.reload();
    await ctx.command.list();
  },
};
`
  const packageFile = (name: string) => Buffer.from(
    JSON.stringify({ name, version: '0.1.0', type: 'module', exports: { '.': './index.mjs' } }) + '\n',
  )

  return {
    blockers: [join(root, 'opencode.json'), join(root, 'opencode.jsonc'), join(local, 'opencode.json')],
    files: [
      { name: commandsId + '-package', path: join(commandsDir, 'package.json'), content: packageFile(commandsId) },
      { name: commandsId + '-entry', path: join(commandsDir, 'index.mjs'), content: Buffer.from(commands) },
      { name: commandsId + '-config', path: join(local, 'opencode.jsonc'),
        content: Buffer.from(JSON.stringify({
          plugins: ['./helm-' + slug + '-commands'],
          skills: ['./.opencode/helm-' + slug],
        }, null, 2) + '\n') },
    ],
  }
}
