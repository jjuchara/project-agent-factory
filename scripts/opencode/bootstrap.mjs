import { lstat, readFile, readlink, realpath, mkdir, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const optional = async (file) => {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};

// Token spans let us modify only the owned array element while retaining JSONC comments.
export function tokenize(source) {
  const tokens = [];
  const pattern = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|[{}\[\],:]|true\b|false\b|null\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/gy;
  let offset = 0;
  while (offset < source.length) {
    pattern.lastIndex = offset;
    const match = pattern.exec(source);
    if (!match) throw new Error(`Invalid JSONC at offset ${offset}`);
    offset = pattern.lastIndex;
    if (/^\s|^\/\//.test(match[0]) || match[0].startsWith('/*')) continue;
    tokens.push({ text: match[0], start: match.index, end: offset });
  }
  return tokens;
}

export function parseJsonc(source) {
  const tokens = tokenize(source);
  // JSON.parse supplies the grammar validation after comments and trailing commas are removed.
  const clean = tokens.filter((token, index) => token.text !== ',' || !['}', ']'].includes(tokens[index + 1]?.text));
  const value = JSON.parse(clean.map((token) => token.text).join(' '));
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Config must be an object');
  const keys = new Set();
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (depth === 1 && tokens[i + 1]?.text === ':' && token.text.startsWith('"')) {
      const key = JSON.parse(token.text);
      if (keys.has(key)) throw new Error(`Duplicate config key: ${key}`);
      keys.add(key);
    }
    if (['{', '['].includes(token.text)) depth++;
    if (['}', ']'].includes(token.text)) depth--;
  }
  return { value, tokens };
}

export function editPlugins(source, entry, disable = false, baseDirectory = process.cwd()) {
  const { value, tokens } = parseJsonc(source);
  if ('plugin' in value || 'permission' in value) throw new Error('V1 config must be migrated explicitly');
  const plugins = value.plugins ?? [];
  if (!Array.isArray(plugins)) throw new Error('plugins must be an array');
  const normalized = (item) => {
    if (typeof item !== 'string') return item;
    if (item.startsWith('file://')) return fileURLToPath(item);
    return item.startsWith('.') || path.isAbsolute(item) ? path.resolve(baseDirectory, item) : item;
  };
  const matches = plugins.map((item, i) => normalized(typeof item === 'string' ? item : item?.package) === normalized(entry) ? i : -1).filter((i) => i >= 0);
  if (matches.length > 1) throw new Error('Duplicate plugin activation');
  if (matches.length && typeof plugins[matches[0]] !== 'string') throw new Error('Existing plugin options require manual review');
  if (!disable && matches.length || disable && !matches.length) return source;
  let depth = 0;
  const keyIndex = tokens.findIndex((token, i) => {
    const found = depth === 1 && token.text.startsWith('"') && JSON.parse(token.text) === 'plugins' && tokens[i + 1]?.text === ':';
    if (['{', '['].includes(token.text)) depth++;
    if (['}', ']'].includes(token.text)) depth--;
    return found;
  });
  if (keyIndex < 0) {
    const end = tokens.at(-1).start;
    const last = tokens.at(-2).text;
    return source.slice(0, end) + `${last === '{' || last === ',' ? '' : ','}\n  "plugins": [${JSON.stringify(entry)}]\n` + source.slice(end);
  }
  const start = keyIndex + 2;
  let end = start + 1;
  depth = 1;
  for (; end < tokens.length; end++) {
    if (['{', '['].includes(tokens[end].text)) depth++;
    if (['}', ']'].includes(tokens[end].text)) depth--;
    if (!depth) break;
  }
  if (!disable) {
    const previous = tokens[end - 1].text;
    const offset = tokens[end].start;
    return source.slice(0, offset) + `${previous === '[' || previous === ',' ? '' : ','}\n    ${JSON.stringify(entry)}\n  ` + source.slice(offset);
  }
  // Owned activations are string elements, never objects with user options.
  let index;
  let element = 0;
  depth = 0;
  for (let i = start + 1; i < end; i++) {
    const token = tokens[i];
    if (!depth && element === matches[0] && token.text.startsWith('"')) { index = i; break; }
    if (['{', '['].includes(token.text)) depth++;
    if (['}', ']'].includes(token.text)) depth--;
    if (!depth && token.text === ',') element++;
  }
  if (index === undefined) throw new Error('Cannot locate owned plugin entry');
  const comma = tokens[index + 1].text === ',' ? tokens[index + 1] : tokens[index - 1].text === ',' ? tokens[index - 1] : null;
  const removals = [tokens[index], ...(comma ? [comma] : [])].sort((a, b) => b.start - a.start);
  for (const token of removals) source = source.slice(0, token.start) + source.slice(token.end);
  return source;
}

async function safeDirectory(target) {
  let current = path.resolve(target);
  while (true) {
    try {
      const info = await lstat(current);
      const systemAlias = process.platform === 'darwin' && ['/tmp', '/var'].includes(current)
        && await realpath(current) === `/private${current}`;
      if (info.isSymbolicLink() && !systemAlias) throw new Error(`Symlink configuration path: ${target}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (current === path.dirname(current)) return;
    current = path.dirname(current);
  }
}

export async function bootstrap({ configDirectory, pluginDirectory, agents, write = false, disable = false }) {
  const directory = path.resolve(configDirectory);
  const candidates = [path.join(directory, 'opencode.json'), path.join(directory, 'opencode.jsonc')];
  await Promise.all(candidates.map(safeDirectory));
  const contents = await Promise.all(candidates.map(optional));
  if (contents.every((item) => item !== null)) throw new Error('Both JSON and JSONC configs exist; resolve precedence explicitly');
  const index = contents[0] !== null ? 0 : 1;
  const file = candidates[index];
  const before = contents[index];
  if (agents) {
    // A native config definition with the same ID would merge into the linked role.
    const rootDirectory = path.dirname(directory);
    const rootConfigs = ['opencode.json', 'opencode.jsonc'].map((name) => path.join(rootDirectory, name));
    await Promise.all(rootConfigs.map(safeDirectory));
    const relevant = [before, ...await Promise.all(rootConfigs.map(optional))];
    for (const text of relevant.filter((item) => item !== null)) {
      const { value } = parseJsonc(text);
      if (Object.keys(value.agents ?? {}).some((id) => id.startsWith(agents.namespace + '/'))) {
        throw new Error(`Agent configuration conflicts with namespace: ${agents.namespace}`);
      }
      if (Object.keys(value.commands ?? {}).some((id) => id === agents.namespace || id.startsWith(agents.namespace + '-'))) {
        throw new Error(`Command configuration conflicts with namespace: ${agents.namespace}`);
      }
    }
  }
  const entry = path.resolve(pluginDirectory);
  const after = editPlugins(before ?? '{\n}\n', entry, disable, directory);
  parseJsonc(after);
  const links = [];
  const windows = process.platform === 'win32';
  if (agents) {
    const destination = path.join(directory, 'agents', agents.namespace);
    const parent = path.dirname(destination);
    const source = path.resolve(agents.source);
    await safeDirectory(parent);
    if (!disable) await safeDirectory(source);
    const expected = windows ? source : path.relative(parent, source);
    let existing;
    try {
      const info = await lstat(destination);
      if (!info.isSymbolicLink()) throw new Error(`Agent activation conflict: ${destination}`);
      const target = await readlink(destination);
      // Windows readlink may return a namespaced absolute target. Compare the stored
      // target without following it so an owned link can be removed after kit removal.
      const owned = windows
        ? path.toNamespacedPath(path.resolve(parent, target)) === path.toNamespacedPath(source)
        : target === expected;
      if (!owned) throw new Error(`Agent activation conflict: ${destination}`);
      existing = true;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    links.push({ path: destination, target: expected, action: disable ? existing ? 'delete' : 'unchanged' : existing ? 'unchanged' : 'create' });
  }
  const report = { write, disable, config: file, before, after, links, plugin: entry, note: 'Review and explicitly authorize --write. No models, dependencies, MCP or browsers are installed.' };
  if (!write) return report;
  if (await optional(file) !== before) throw new Error('Configuration changed during preview');
  if (after !== (before ?? '{\n}\n')) {
    await mkdir(directory, { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, after, { flag: 'wx' });
    await rename(temporary, file);
  }
  for (const link of links) {
    if (link.action === 'delete') await unlink(link.path);
    if (link.action === 'create') {
      await mkdir(path.dirname(link.path), { recursive: true });
      await symlink(link.target, link.path, windows ? 'junction' : 'dir');
    }
  }
  return report;
}

export function bootstrapFlags(argv) {
  for (const flag of argv) if (!['--check', '--write', '--disable'].includes(flag)) throw new Error(`Unknown flag: ${flag}`);
  if (argv.includes('--write') && argv.includes('--check')) throw new Error('Choose --check or --write');
  return { write: argv.includes('--write'), disable: argv.includes('--disable') };
}
