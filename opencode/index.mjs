import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createPlugin } from '../scripts/opencode/runtime.mjs';

const names = ['project-agents-init', 'project-agents-update', 'project-docs-prepare', 'project-agent-factory-help'];
const skills = await Promise.all(names.map(async (id) => {
  const path = fileURLToPath(new URL(`../skills/${id}/SKILL.md`, import.meta.url));
  const source = await readFile(path, 'utf8');
  return { id, path, description: source.match(/^description: (.*)$/m)[1] };
}));

export default createPlugin({ id: 'project-agent-factory', skills });
