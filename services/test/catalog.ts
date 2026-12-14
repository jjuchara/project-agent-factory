import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { runSpecification, specificationRoutes } from './specification/index.mjs'
import { executionRoutes, executionTypes, runExecution } from './execution/execution.mjs'
import profile from '../../assets/browser-testing/testing-profile.schema.json'
import coverage from '../../assets/browser-testing/bdd-coverage.schema.json'
import run from '../../assets/browser-testing/bdd-run.schema.json'

const schemas = { 'testing-profile': profile, 'bdd-coverage': coverage, 'bdd-run': run }

export function testOperations(root: string, execution: boolean, ownsDirectory: (path: string) => boolean, migratedKit?: string) {
  function checkPath(target: string) {
    const suffix = relative(root, target)
    const parts = suffix.split(sep)
    const profile = parts.join('/') === '.projectAgents/testing/profile.json'
    if (isAbsolute(suffix) || parts[0] === '..' || parts.some(part =>
      /:/.test(part) || ['.git', '.helm', ...(execution && profile ? [] : ['.projectagents'])].includes(part.toLowerCase()))) {
      throw new Error('Invalid testing path')
    }
    let cursor = root
    for (const part of parts) {
      cursor = join(cursor, part)
      const entry = lstatSync(cursor, { throwIfNoEntry: false })
      if (!entry) break
      if (entry.isSymbolicLink() && profile && execution && part === '.projectAgents' && migratedKit &&
          realpathSync(cursor) === join(root, migratedKit) && ownsDirectory(join(root, migratedKit))) continue
      if (entry.isSymbolicLink() || (entry.isDirectory() ? !ownsDirectory(cursor) : !entry.isFile())) {
        throw new Error('Invalid testing target')
      }
    }
  }

  const input = { type: 'object', additionalProperties: false, required: ['args'],
    properties: { args: { type: 'array', items: { type: 'string' } } } }
  const options = {
    checkPath, workspace: root,
    schemas: () => [...executionTypes, 'bdd-registry', 'bdd-conversion', 'specification-manifest']
      .map(name => name + '.schema.json').sort(),
    schema: (name: keyof typeof schemas) => schemas[name],
  }
  const routes = [
    ...specificationRoutes.map(route => ({ ...route, execution: false, field:
      route.legacy === 'inspect-bdd' ? 'scenarios' : route.legacy === 'prepare-bundle' ? 'specReady' : 'valid' })),
    ...(execution ? executionRoutes.map(route => ({ ...route, execution: true })) : []),
  ]
  return routes.map(({ id, legacy, cli, field, execution: executionOnly }) => ({
    id, scope: 'project' as const,
    effects: ['test.bundle.prepare', 'test.infrastructure.apply'].includes(id) ? ['read', 'write'] as const : ['read'] as const,
    route: { cli, native: 'helm_' + id.replace(/[.-]/g, '_') },
    input,
    result: field ? { type: 'object', required: [field] } : { type: 'array', items: { type: 'string' } },
    run: (input: unknown) => {
      const { args } = input as { args: string[] }
      const type = args.lastIndexOf('--type')
      const executionData = execution && legacy === 'validate-data' && type >= 0 && executionTypes.includes(args[type + 1])
      return executionOnly || executionData
        ? runExecution(legacy, args, options)
        : runSpecification(legacy, args, checkPath)
    },
  }))
}
