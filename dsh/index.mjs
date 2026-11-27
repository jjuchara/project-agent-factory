import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPlugin } from '../scripts/dsh/runtime.mjs';

const names = ['project-agents-init', 'project-agents-update', 'project-docs-prepare', 'project-agent-factory-help'];
const skills = names.map((id) => {
  const path = fileURLToPath(new URL(`../skills/${id}/SKILL.md`, import.meta.url));
  return { id, path, description: readFileSync(path, 'utf8').match(/^description: (.*)$/m)[1] };
});
const plugin = createPlugin({ id: 'project-agent-factory', skills });
export const { name, inject, apply } = plugin;
