import { readFile, mkdir, writeFile, rename, unlink, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

const optional = async (file) => { try { return await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
async function noSymlinks(target) {
  for (let current = target; ; current = path.dirname(current)) {
    try {
      const systemAlias = process.platform === 'darwin' && ['/tmp', '/var'].includes(current)
        && await realpath(current) === `/private${current}`;
      if ((await lstat(current)).isSymbolicLink() && !systemAlias) throw new Error(`Symlink activation path: ${current}`);
    }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (path.dirname(current) === current) return;
  }
}

// An isolated --patch overlay avoids rewriting any profile or machine configuration.
export async function bootstrap({ directory, plugin, id, write = false, disable = false }) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error('Invalid activation ID');
  const target = path.join(path.resolve(directory), `${id}.patch.yml`);
  await noSymlinks(target);
  const entry = await realpath(plugin);
  const content = JSON.stringify([{ insert: [{ id, name: entry }] }], null, 2) + '\n';
  const current = await optional(target);
  if (current !== null && current !== content) throw new Error(`Activation conflict: ${target}`);
  const action = disable ? current === null ? 'unchanged' : 'delete' : current === null ? 'create' : 'unchanged';
  if (write && action !== 'unchanged') {
    if (action === 'delete') await unlink(target);
    else {
      await mkdir(path.dirname(target), { recursive: true });
      const temporary = `${target}.${process.pid}.tmp`;
      await writeFile(temporary, content, { flag: 'wx' });
      await rename(temporary, target);
    }
  }
  return { write, action, path: target, content: disable ? null : content,
    launchArguments: disable ? [] : ['web', '--patch', target],
    note: 'Only the overlay is managed. Launch with --patch explicitly; profile installation, hook trust and MCP need separate approval.' };
}

export function bootstrapFlags(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--write') result.write = true;
    else if (arg === '--check') result.check = true;
    else if (arg === '--disable') result.disable = true;
    else if (arg === '--directory' && argv[index + 1] && !argv[index + 1].startsWith('--')) result.directory = argv[++index];
    else throw new Error(`Unknown bootstrap argument: ${arg}`);
  }
  if (result.check && result.write) throw new Error('Choose --check or --write');
  delete result.check;
  return result;
}
