import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

const within = (root, target) => target === root || target.startsWith(root + path.sep);

// Location belongs to the session, never to the server/plugin instance. Fail closed.
export async function ownsSession(ctx, sessionID, root) {
  try {
    const session = await ctx.session.get({ sessionID });
    const directory = await realpath(session.location.directory);
    if (!within(root, directory)) return false;
    // A nested kit or Git repository is a different project, even under our root.
    for (let current = directory; current !== root; current = path.dirname(current)) {
      for (const marker of ['.git', '.projectAgents/project-profile.json']) {
        try { await realpath(path.join(current, marker)); return false; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
    return true;
  } catch { return false; }
}

// Native V2 Plugin.define is an identity function; the structural export needs no SDK install.
export function createPlugin({ id, root, skills, contextFiles = [], learn }) {
  return {
    id,
    async setup(ctx) {
      if (!/^2\./.test(ctx.app.version.replace(/^v/, ''))) throw new Error('OpenCode V2 is required');
      const canonicalRoot = root ? await realpath(root) : null;
      const loaded = await Promise.all(skills.map(async (skill) => ({
        ...skill,
        path: await realpath(skill.path),
        content: (await readFile(skill.path, 'utf8')).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ''),
      })));
      await ctx.skill.transform((editor) => {
        for (const skill of loaded) {
          // Repository-local Codex skills may already be discovered by OpenCode.
          const existing = editor.get(skill.id);
          if (existing && existing.path !== skill.path) throw new Error(`Skill conflict: ${skill.id}`);
          if (!existing) editor.add({ name: skill.id, ...skill });
        }
      });
      await ctx.command.transform((editor) => {
        for (const skill of loaded) editor.add({
          name: skill.id,
          description: skill.description,
          async execute({ sessionID, prompt, delivery }) {
            if (canonicalRoot && !await ownsSession(ctx, sessionID, canonicalRoot)) {
              throw new Error('Workflow session belongs to another project');
            }
            await ctx.session.prompt({
              ...prompt, sessionID, delivery,
              skills: [...(prompt.skills ?? []).filter((item) => item.id !== skill.id), { id: skill.id }],
            });
          },
        });
      });
      if (canonicalRoot) await ctx.session.hook('context', async (event) => {
        if (!await ownsSession(ctx, event.sessionID, canonicalRoot)) return;
        const parts = await Promise.all(contextFiles.map(async (relative) => {
          const target = await realpath(path.join(canonicalRoot, relative));
          if (!within(canonicalRoot, target)) throw new Error(`Context escapes project: ${relative}`);
          return `# ${relative}\n${await readFile(target, 'utf8')}`;
        }));
        event.system.push({ type: 'text', text: parts.join('\n\n') +
          `\n\nAfter substantial work, invoke /${learn} explicitly to review durable learning. No blocking completion hook is installed.` });
      });
    },
  };
}
