import { randomUUID } from 'node:crypto'
import { readSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { launchedBundle, sameBundle } from './release'
import { projectWorktrees, resolveBinding } from './binding'
import { createCatalog } from './catalog'
import type { Authority } from './catalog'
import { errorResponse, protocolVersion, sameScope, schemaVersion, validRequest } from './protocol'
import { matchExecution } from '../../services/test/execution/execution.mjs'
import { testOperations } from '../../services/test/catalog'
import { matchSpecification } from '../../services/test/specification/index.mjs'
import { previewArtifactStorage } from '../../services/artifacts/storage'
import { discover } from '../../services/agents/discovery'
import { draftSchema, exportContext, packageSchema, validateContext } from '../../services/context/package'
import type { ContextPackage } from '../../services/context/package'
import { workspaceFingerprint } from '../../services/context/files'
import { activateProvider, activationInput, activationProviders, deactivateProvider, previewActivation, previewRemoval } from '../../services/installer/activation'
import { previewManualBlueprint } from '../../services/installer/analysis'
import { installPreflight, installPreviewInput, previewInstallation } from '../../services/installer/preview'
import { migrate, migrationPreview } from '../../services/installer/cutover'
import { updateProject, updateReads, updateWrites } from '../../services/installer/update'
import { applyInstallation, installApplyInput, installPlanInput, planInstallation } from '../../services/installer/transaction'

const noInput = { type: 'object', additionalProperties: false }

function request(operation: string, scope?: Authority['scope']) {
  return { protocolVersion, schemaVersion, requestId: randomUUID(), operation, input: {}, ...(scope && { scope }) }
}

function readRequest() {
  const buffer = Buffer.alloc(1024 * 1024 + 1)
  let offset = 0
  while (offset < buffer.length) {
    const count = readSync(0, buffer, offset, buffer.length - offset, null)
    if (!count) return JSON.parse(buffer.subarray(0, offset).toString('utf8'))
    offset += count
  }
  throw new Error('Request exceeds limit')
}

async function run(args: string[]) {
  const headless = args.length === 1 && args[0] === 'request'
  const command = args.length === 0 || (args.length === 1 && args[0] === '--help') ? ['help'] : args
  const update = args.length === 3 && args[0] === 'project' && args[1] === 'update' &&
    [...updateReads, ...updateWrites].find(action => action === args[2])
  const updateWrite = update && updateWrites.includes(update)
  const migration = args.length === 3 && args[0] === 'project' && args[1] === 'migrate' &&
    ['apply', 'rollback'].find(action => action === args[2])
  const explicitApply = args.length === 3 && args[0] === 'project' && args[1] === 'install' && args[2] === 'apply'
  const activationProvider = args.length === 4 && args[0] === 'project' && args[1] === 'install' &&
    ['activate', 'deactivate'].includes(args[2]) && activationProviders.find(provider => provider === args[3])
  let value: unknown = request('core.help')
  if (explicitApply || activationProvider || updateWrite || migration) {
    try {
      const operation = migration ? 'installer.migration-' + migration : updateWrite ? 'installer.update-' + update :
        explicitApply ? 'installer.apply' : 'installer.' + args[2] + '-' + activationProvider
      value = { ...request(operation), input: readRequest() }
    } catch {
      return errorResponse(null, 'invalid-request')
    }
  }
  if (headless) {
    try {
      value = readRequest()
    } catch {
      return errorResponse(null, 'invalid-request')
    }
    if (!validRequest(value)) return errorResponse(value, 'invalid-request')
    if (value.protocolVersion !== protocolVersion || value.schemaVersion !== schemaVersion) {
      return errorResponse(value, 'unsupported-version')
    }
  }

  const installerRequest = headless && validRequest(value) &&
    ['installer.migration-plan', 'installer.preflight', 'installer.analysis-preview', 'installer.preview', 'installer.plan', 'installer.apply'].includes(value.operation)
  const installerCli = command.length === 3 && command[0] === 'project' &&
    ((command[1] === 'install' && command[2] === 'preflight') || (command[1] === 'migrate' && command[2] === 'plan'))
  const bundle = launchedBundle(process.env)
  let binding: ReturnType<typeof resolveBinding>
  const state = process.env.HELM_BINDINGS_DIR ?? join(homedir(), '.helm-project', 'bindings')
  if (!installerRequest && !installerCli && !explicitApply && !migration) {
    try {
      binding = resolveBinding(process.cwd(), state)
    } catch {
      return errorResponse(value, 'binding-invalid')
    }
  }
  if (!update && binding?.runtime !== undefined) {
    if (!binding.runtime || !sameBundle(binding.runtime, bundle)) return errorResponse(value, 'runtime-pin-mismatch')
    if (!/^[a-f0-9]{64}$/.test(binding.runtime.projectLockSha256) || !binding.project.paths.lock ||
        workspaceFingerprint(binding.anchor, binding.project.paths.lock) !== binding.runtime.projectLockSha256) {
      return errorResponse(value, 'binding-invalid')
    }
  }
  if (activationProvider || updateWrite) value = { ...(value as object), scope: binding?.scope }
  const testing = command[0] === 'test' ? matchSpecification(command) ?? matchExecution(command) : undefined
  const testWrite = testing && ['test.bundle.prepare', 'test.infrastructure.apply'].includes(testing.id) && testing.args.includes('--write')
  const authority: Authority = { scope: binding?.scope,
    allowedEffects: explicitApply || activationProvider || updateWrite || migration || testWrite ? ['read', 'write'] : ['read'], capabilities: [] }
  const worktrees = () => projectWorktrees(process.cwd(), state)
  const fingerprint = (ref: string) => {
    if (!binding) return undefined
    try {
      const parent = resolveBinding(dirname(join(binding.root, ref)), state)
      if (!sameScope(binding.scope, parent?.scope)) return undefined
      return workspaceFingerprint(binding.root, ref)
    } catch {
      return undefined
    }
  }
  const acknowledgement = { type: 'object', required: ['valid'], properties: { valid: { type: 'boolean' } } }
  const path = process.env.PATH ?? ''
  const catalog = createCatalog([
    {
      id: 'core.help', scope: 'global', effects: ['read'], input: noInput,
      route: { cli: ['help'], native: 'helm_help' },
      result: { type: 'array', items: { type: 'object', required: ['id', 'scope', 'effects'] } },
      run: (_input, caller): unknown => catalog.list(caller),
    },
    {
      id: 'installer.preflight', scope: 'global', effects: ['read'], input: noInput,
      route: { cli: ['project', 'install', 'preflight'], native: 'helm_installer_preflight' },
      result: { type: 'object', required: ['root', 'platform', 'architecture', 'route'] },
      run: () => installPreflight(process.cwd(), path),
    },
    {
      id: 'installer.analysis-preview', scope: 'global', effects: ['read'],
      input: { type: 'object', additionalProperties: false, required: ['request', 'blueprint'],
        properties: { request: { type: 'object' }, blueprint: { type: 'object' } } },
      route: { native: 'helm_installer_analysis_preview' },
      result: { type: 'object', required: ['proposal', 'approvalDigest', 'state'] },
      run: input => {
        const { request, blueprint } = input as { request: unknown, blueprint: unknown }
        return previewManualBlueprint(process.cwd(), request, blueprint)
      },
    },
    {
      id: 'installer.preview', scope: 'global', effects: ['read'], input: installPreviewInput,
      route: { native: 'helm_installer_preview' },
      result: { type: 'object', required: ['state', 'preflight'] },
      run: input => previewInstallation(process.cwd(), path, input),
    },
    {
      id: 'installer.plan', scope: 'global', effects: ['read'], input: installPlanInput,
      route: { native: 'helm_installer_plan' },
      result: { type: 'object', required: ['files', 'planDigest'] },
      run: input => planInstallation(process.cwd(), path, state, input, bundle),
    },
    {
      id: 'installer.migration-plan', scope: 'global', effects: ['read'], input: noInput,
      route: { cli: ['project', 'migrate', 'plan'], native: 'helm_installer_migration_plan' },
      result: { type: 'object', required: ['state', 'worktrees', 'planDigest'] },
      run: () => migrationPreview(process.cwd(), state, bundle),
    },
    ...['apply', 'rollback'].map(action => ({
      id: 'installer.migration-' + action, scope: 'global' as const, effects: ['read', 'write'] as const,
      input: activationInput, result: { type: 'object', required: ['state', 'planDigest'] },
      run: (input: unknown) => migrate(process.cwd(), state, bundle, action,
        (input as { approvedPlanDigest: string }).approvedPlanDigest),
    })),
    {
      id: 'installer.apply', scope: 'global', effects: ['read', 'write'], input: installApplyInput,
      result: { type: 'object', required: ['files', 'planDigest', 'state', 'receiptPath'] },
      run: input => applyInstallation(process.cwd(), path, state, input, bundle),
    },
    ...(binding?.runtime ? [...updateReads, ...updateWrites].map(action => {
      const write = updateWrites.includes(action)
      return {
        id: 'installer.update-' + action, scope: 'project' as const,
        effects: write ? ['read', 'write'] as const : ['read'] as const,
        input: write ? activationInput : noInput,
        route: write ? undefined : { cli: ['project', 'update', action], native: 'helm_update_' + action },
        result: { type: 'object', required: ['state', 'planDigest'] },
        run: (input: unknown) => binding && updateProject(binding, state, bundle, action,
          (input as { approvedPlanDigest?: string }).approvedPlanDigest),
      }
    }) : []),
    ...(binding?.runtime ? activationProviders.flatMap(provider => [
      {
        id: 'installer.removal-plan-' + provider, scope: 'project' as const, effects: ['read'] as const, input: noInput,
        route: { cli: ['project', 'install', 'removal-plan', provider], native: 'helm_installer_removal_plan_' + provider },
        result: { type: 'object', required: ['planDigest', 'files', 'conflicts'] },
        run: () => binding && previewRemoval(binding, state, provider),
      },
      {
        id: 'installer.deactivate-' + provider, scope: 'project' as const, effects: ['read', 'write'] as const,
        input: activationInput, result: { type: 'object', required: ['state', 'removed'] },
        run: (input: unknown) => binding && deactivateProvider(binding, state, provider, input),
      },
    ]) : []),
    ...activationProviders.flatMap(provider => [
      {
        id: 'installer.activation-plan-' + provider, scope: 'project' as const, effects: ['read'] as const, input: noInput,
        route: { cli: ['project', 'install', 'activation-plan', provider], native: 'helm_installer_activation_plan_' + provider },
        result: { type: 'object', required: ['planDigest', 'files', 'conflicts'] },
        run: () => binding && previewActivation(binding, state, provider),
      },
      {
        id: 'installer.activate-' + provider, scope: 'project' as const, effects: ['read', 'write'] as const, input: activationInput,
        result: { type: 'object', required: ['planDigest', 'files', 'state'] },
        run: (input: unknown) => binding && activateProvider(binding, state, provider, input),
      },
    ]),
    {
      id: 'project.status', scope: 'project', effects: ['read'], input: noInput,
      route: { cli: ['project', 'status'], native: 'helm_project_status' },
      result: { type: 'object', required: ['scope', 'slug', 'root', 'cwd', 'artifacts'] },
      run: () => binding && ({
        scope: binding.scope, slug: binding.project.slug, root: binding.root, cwd: binding.cwd,
        artifacts: previewArtifactStorage(binding),
        runtime: binding.runtime,
      }),
    },
    {
      id: 'agents.discover', scope: 'project', effects: ['read'], input: noInput,
      route: { cli: ['agents', 'discover'], native: 'helm_agents_discover' },
      result: { type: 'object', required: ['installed', 'workspaces', 'history', 'processes', 'addressable', 'nextAction'] },
      run: () => discover({ path: process.env.PATH ?? '', workspaces: worktrees(),
        history: [], processes: [], endpoints: [], now: Date.now() }),
    },
    {
      id: 'context.export', scope: 'project', effects: ['read'],
      route: { native: 'helm_context_export' },
      input: { type: 'object', required: ['draft'], additionalProperties: false,
        properties: { draft: draftSchema, previous: packageSchema } },
      result: acknowledgement,
      run: (input, caller) => {
        const { draft, previous } = input as { draft: { target: ContextPackage['draft']['target'] }, previous?: ContextPackage }
        const target = worktrees().find(({ scope }) => sameScope(scope, draft.target))
        if (!caller.scope || !target) return { valid: false, issue: 'scope' }
        return exportContext(draft, caller.scope, target.scope, Date.now(), fingerprint, previous)
      },
    },
    {
      id: 'context.validate', scope: 'project', effects: ['read'],
      route: { native: 'helm_context_validate' },
      input: packageSchema, result: acknowledgement,
      run: (input, caller) => {
        const packet = input as ContextPackage
        const target = worktrees().find(({ scope }) => sameScope(scope, packet.draft.target))
        if (!caller.scope || !target) return { valid: false, issue: 'scope' }
        return validateContext(packet, caller.scope, target.scope, Date.now(), fingerprint)
      },
    },
    ...(binding?.project.services.includes('test') ? testOperations(binding.root, binding.project.services.includes('test.execution'),
      directory => sameScope(binding?.scope, resolveBinding(directory, state)?.scope),
      binding.project.paths.legacy === '.projectAgents' ? binding.project.slug + '-helm' : undefined) : []),
  ])
  if (testing) {
    value = { ...request(testing.id, authority.scope), input: { args: testing.args } }
  } else if (!headless && !explicitApply && !activationProvider && !updateWrite && !migration) {
    const operation = catalog.list(authority).find(({ route }) => route?.cli &&
      route.cli.length === command.length && route.cli.every((arg, index) => arg === command[index]))
    if (!operation) return errorResponse(value, 'unknown-operation')
    value = request(operation.id, operation.scope === 'project' ? authority.scope : undefined)
  }
  return catalog.dispatch(value, authority)
}

void run(process.argv.slice(2)).then(response => {
  process.stdout.write(JSON.stringify(response) + '\n')
  process.exitCode = 'error' in response ? 1 : 0
})
