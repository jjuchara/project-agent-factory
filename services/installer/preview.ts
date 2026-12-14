import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { bindingFile, describeInstallBinding, inspectBindingTarget } from '../../core/runtime-core/binding'
import { validator } from '../../core/runtime-core/protocol'
import { findExecutable, installedProviders } from '../agents/discovery'
import { describeArtifactDirectory, previewArtifactStorage } from '../artifacts/storage'
import { requireBlueprintApproval } from './analysis'

const providers = ['codex', 'claude', 'opencode', 'dsh']
export const installPreviewInput = {
  type: 'object', additionalProperties: false,
  required: ['request', 'proposal', 'approvedDigest', 'projectId', 'mode', 'providers', 'artifacts'],
  properties: {
    request: { type: 'object' },
    proposal: { type: 'object' },
    approvedDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    projectId: { type: 'string', maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' },
    mode: { enum: ['standalone', 'orchestration'] },
    bddExecution: { type: 'boolean' },
    bddSpecification: { type: 'boolean' },
    jobLimit: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    providers: { type: 'array', uniqueItems: true, minItems: 1, items: { enum: providers } },
    artifacts: {
      type: 'object', additionalProperties: false,
      properties: { externalRoot: { type: 'string', minLength: 1 }, section: { type: 'string' } },
    },
  },
  if: { properties: { mode: { const: 'orchestration' } } },
  then: { required: ['jobLimit'] },
  else: { not: { required: ['jobLimit'] } },
}
type PreviewInput = {
  request: unknown, proposal: unknown, approvedDigest: string, projectId: string,
  mode: 'standalone' | 'orchestration', jobLimit?: number, bddSpecification?: boolean, bddExecution?: boolean, providers: string[],
  artifacts: { externalRoot?: string, section?: string },
}
const validInput = validator.compile<PreviewInput>(installPreviewInput)

export function installPreflight(cwd: string, path: string) {
  const target = inspectBindingTarget(cwd)
  return {
    ...target,
    platform: process.platform, architecture: process.arch,
    launcherOnPath: findExecutable('helm-project', path) ?? null,
    installedProviders: installedProviders(path),
    route: target.bindingPresent || target.legacyKitPresent ? 'update-or-migrate' :
      target.gitAnchor && target.gitAnchor !== target.root ? 'use-project-anchor' : 'clean-install',
  }
}

export function occupied(path: string) {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export function prepareInstallation(cwd: string, path: string, input: unknown) {
  if (!validInput(input)) throw new Error('Invalid installer input')
  const preflight = installPreflight(cwd, path)
  if (preflight.legacyKitPresent || (preflight.gitAnchor && preflight.gitAnchor !== preflight.root)) {
    throw new Error('Installation requires the project anchor without a legacy kit')
  }

  const analysis = requireBlueprintApproval(preflight.root, input.request, input.proposal, input.approvedDigest)
  const slug = analysis.proposal.blueprint.project.slug
  const kit = slug + '-helm'
  const paths = { marker: join(preflight.root, bindingFile), kit: join(preflight.root, kit) }

  const project = {
    schemaVersion: 1, projectId: input.projectId, slug, mode: input.mode,
    services: ['agents', 'context', ...(input.mode === 'orchestration' ? ['execution'] : []),
      ...(input.bddSpecification || input.bddExecution ? ['test'] : []), ...(input.bddExecution ? ['test.execution'] : [])],
    paths: { kit },
  }
  const artifactStorage = {
    ...(input.artifacts.section !== undefined && { section: input.artifacts.section }),
    ...(input.artifacts.externalRoot !== undefined && { external: describeArtifactDirectory(input.artifacts.externalRoot) }),
  }
  const binding = describeInstallBinding(preflight.root, project, artifactStorage)
  const artifacts = previewArtifactStorage({ scope: binding.scope, anchor: binding.record.root, artifactStorage })
  const conflicts = artifacts.state === 'available' ? [] : ['artifact-storage-unavailable']
  const activation = input.providers.map(provider => ({
    provider,
    executable: preflight.installedProviders.find(entry => entry.provider === provider)?.executable ?? null,
    approval: 'separate',
  }))
  return {
    preflight, project, binding, paths, artifacts, analysis,
    blueprintDigest: analysis.approvalDigest, jobLimit: input.jobLimit ?? null, conflicts, activation,
  }
}

export function previewInstallation(cwd: string, path: string, input: unknown) {
  const preflight = installPreflight(cwd, path)
  if (preflight.route !== 'clean-install') return { state: 'blocked', preflight }
  const { analysis, ...preview } = prepareInstallation(cwd, path, input)
  const conflicts = occupied(preview.paths.kit) ? ['kit-path-occupied', ...preview.conflicts] : preview.conflicts
  return { ...preview, conflicts, state: conflicts.length ? 'blocked' : 'preview' }
}
