import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { publishFile } from '../../core/runtime-core/publish-file'
import type { Scope } from '../../core/runtime-core/protocol'

type ExternalDirectory = { root: string, device: string, inode: string }
export type ArtifactStorage = { section?: string, external?: ExternalDirectory }
type StorageLocation = { anchor: string, scope: Scope, artifactStorage?: ArtifactStorage }
type ArtifactKind = 'jobs' | 'context'

const sectionName = /^[a-z0-9]+(-[a-z0-9]+)*$/
const identity = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function errorCode(error: unknown) {
  return (error as NodeJS.ErrnoException).code
}

function directoryIdentity(root: string) {
  const stat = lstatSync(root, { bigint: true })
  if (!stat.isDirectory()) throw new Error('Artifact root must be a directory')
  return { root, device: String(stat.dev), inode: String(stat.ino) }
}

// Include this snapshot in the installer preview; persist it only on approved apply.
export function describeArtifactDirectory(path: string) {
  if (!isAbsolute(path)) throw new Error('External artifact root must be absolute')
  return directoryIdentity(realpathSync(path))
}

function layout(binding: StorageLocation) {
  const { external, section = 'default' } = binding.artifactStorage ?? {}
  if (typeof section !== 'string' || section.length > 48 || !sectionName.test(section)) {
    throw new Error('Invalid artifact section')
  }
  if (external !== undefined && (!external || typeof external.root !== 'string' || !isAbsolute(external.root) ||
      typeof external.device !== 'string' || typeof external.inode !== 'string')) {
    throw new Error('Invalid external artifact directory')
  }
  const scope = binding.scope
  if (typeof scope.projectId !== 'string' || !identity.test(scope.projectId) || !/^[a-f0-9]{64}$/.test(scope.workspaceId)) {
    throw new Error('Invalid artifact scope')
  }
  const base = external?.root ?? binding.anchor
  const localSegments = external ? [] : ['.helm-project', 'artifacts']
  const projectSegments = [...localSegments, 'project-' + digest(scope.projectId), 'section-' + section]
  const workspaceSegments = [...projectSegments, 'workspace-' + scope.workspaceId]
  return { external, base, localSegments, projectSegments, workspaceSegments }
}

function inspectRoot(base: string, external?: ExternalDirectory) {
  const current = directoryIdentity(base)
  if (realpathSync(base) !== base || (external &&
      (current.device !== external.device || current.inode !== external.inode))) {
    throw new Error('Artifact root identity changed')
  }
}

function traverse(base: string, segments: string[], create: boolean) {
  let directory = base
  for (const segment of segments) {
    directory = join(directory, segment)
    if (create) {
      try {
        mkdirSync(directory, { mode: 0o700 })
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error
      }
    }
    try {
      if (!lstatSync(directory).isDirectory()) throw new Error('Unsafe artifact directory')
    } catch (error) {
      if (!create && errorCode(error) === 'ENOENT') return directory
      throw error
    }
  }
  return directory
}

export function previewArtifactStorage(binding: StorageLocation) {
  const { external, base, localSegments, projectSegments, workspaceSegments } = layout(binding)
  const paths = {
    mode: external ? 'external' : 'local',
    root: join(base, ...localSegments),
    projectPrefix: join(base, ...projectSegments),
    writeScope: join(base, ...workspaceSegments),
  }
  try {
    inspectRoot(base, external)
    for (const kind of ['jobs', 'context']) traverse(base, [...workspaceSegments, kind], false)
    return { ...paths, state: 'available' }
  } catch {
    return { ...paths, state: 'unavailable' }
  }
}

// Caller supplies an authorized workspace binding and a stable record ID.
export function publishArtifact(binding: StorageLocation, kind: ArtifactKind, id: string, content: Buffer) {
  if ((kind !== 'jobs' && kind !== 'context') || typeof id !== 'string' || !identity.test(id)) {
    throw new Error('Invalid artifact record')
  }
  const { external, base, workspaceSegments } = layout(binding)
  inspectRoot(base, external)
  const directory = traverse(base, [...workspaceSegments, kind], true)
  const path = join(directory, digest(id) + '.json')
  try {
    return publishFile(path, content)
  } catch (error) {
    if (error instanceof Error && error.message === 'Existing file collision') throw new Error('Artifact ID collision')
    throw error
  }
}
