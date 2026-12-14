import { lstatSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { runSpecification, specificationRoutes } from './specification/index.mjs'

export function specificationOperations(root: string, ownsDirectory: (path: string) => boolean) {
  function checkPath(target: string) {
    const suffix = relative(root, target)
    const parts = suffix.split(sep)
    if (isAbsolute(suffix) || parts[0] === '..' || parts.some(part =>
      /:/.test(part) || ['.git', '.helm', '.projectagents'].includes(part.toLowerCase()))) {
      throw new Error('Invalid specification path')
    }
    let cursor = root
    for (const part of parts) {
      cursor = join(cursor, part)
      const entry = lstatSync(cursor, { throwIfNoEntry: false })
      if (!entry) break
      if (entry.isSymbolicLink() || (entry.isDirectory() ? !ownsDirectory(cursor) : !entry.isFile())) {
        throw new Error('Invalid specification target')
      }
    }
  }

  return specificationRoutes.map(({ id, legacy, cli }) => ({
    id, scope: 'project' as const,
    effects: id === 'test.bundle.prepare' ? ['read', 'write'] as const : ['read'] as const,
    route: { cli, native: 'helm_' + id.replace(/[.-]/g, '_') },
    input: { type: 'object', additionalProperties: false, required: ['args'],
      properties: { args: { type: 'array', items: { type: 'string' } } } },
    result: { type: 'object', required: [legacy === 'inspect-bdd' ? 'scenarios' :
      legacy === 'prepare-bundle' ? 'specReady' : 'valid'] },
    run: (input: unknown) => runSpecification(legacy, (input as { args: string[] }).args, checkPath),
  }))
}
