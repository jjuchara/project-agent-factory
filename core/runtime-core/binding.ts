import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { validator } from './protocol'
import type { InstalledRuntime } from './release'
import type { ArtifactStorage } from '../../services/artifacts/storage'

export const bindingFile = '.helm-project.json'

const projectSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'projectId', 'slug', 'mode', 'services', 'paths'],
  properties: {
    schemaVersion: { const: 1 },
    projectId: { type: 'string', maxLength: 128, pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' },
    slug: { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' },
    mode: { type: 'string', minLength: 1 },
    services: { type: 'array', uniqueItems: true, items: { type: 'string', minLength: 1 } },
    paths: { type: 'object', additionalProperties: { type: 'string', minLength: 1 } },
  },
}

type Project = {
  schemaVersion: 1
  projectId: string
  slug: string
  mode: string
  services: string[]
  paths: Record<string, string>
}

type LocalBinding = {
  schemaVersion: 1
  projectId: string
  root: string
  commonDir: string | null
  artifactStorage?: ArtifactStorage
  runtime?: InstalledRuntime
}

const validProject = validator.compile<Project>(projectSchema)

function id(...parts: (string | null)[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function runGit(cwd: string, args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

function gitLocation(cwd: string) {
  function gitPath(option: string) {
    return realpathSync(runGit(cwd, ['rev-parse', '--path-format=absolute', option]).replace(/\r?\n$/, ''))
  }

  try {
    return { root: gitPath('--show-toplevel'), commonDir: gitPath('--git-common-dir') }
  } catch (error) {
    const failure = error as { status?: number, code?: string }
    if (failure.status !== 128 && failure.code !== 'ENOENT') throw error
    for (let root = cwd; ; root = dirname(root)) {
      if (markerExists(join(root, '.git'))) throw new Error('Cannot resolve Git workspace')
      if (markerExists(join(root, bindingFile))) return undefined
      if (dirname(root) === root) return undefined
    }
  }
}

function markerExists(path: string) {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return false
    throw error
  }
}

function inside(root: string, path: string) {
  const suffix = relative(root, path)
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep)
}

function readProject(root: string) {
  const path = join(root, bindingFile)
  if (!lstatSync(path).isFile()) throw new Error('Invalid project marker')
  const project: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!validProject(project)) throw new Error('Invalid project binding')
  checkPaths(root, project)
  return project
}

function checkPaths(root: string, project: Project) {
  for (const value of Object.values(project.paths)) {
    if (/[:\\]/.test(value) || isAbsolute(value) || value.split('/').includes('..')) {
      throw new Error('Invalid project path')
    }
    const segments = value.split('/')
    let current = root
    for (const segment of segments) {
      current = join(current, segment)
      if (markerExists(current) && !inside(root, realpathSync(current))) {
        throw new Error('Project path escapes its root')
      }
    }
  }
}

export function localRecord(root: string, commonDir: string | null, projectId: string, artifactStorage?: ArtifactStorage) {
  return {
    key: id(commonDir ?? root),
    scope: { projectId, workspaceId: id(projectId, commonDir, root) },
    record: { schemaVersion: 1, projectId, root, commonDir, ...(artifactStorage && { artifactStorage }) } satisfies LocalBinding,
  }
}

// Produces the machine-local record for an explicitly approved bind or rebind.
export function describeBinding(root: string, artifactStorage?: ArtifactStorage) {
  const canonicalRoot = realpathSync(root)
  const git = gitLocation(canonicalRoot)
  const commonDir = git?.root === canonicalRoot ? git.commonDir : null
  return localRecord(canonicalRoot, commonDir, readProject(canonicalRoot).projectId, artifactStorage)
}

export function inspectBindingTarget(cwd: string) {
  const root = realpathSync(cwd)
  if (!statSync(root).isDirectory()) throw new Error('Install target must be a directory')
  const git = gitLocation(root)
  const record = git && runGit(git.root, ['worktree', 'list', '--porcelain', '-z']).split('\0', 1)[0]
  const gitAnchor = record?.startsWith('worktree ') ? realpathSync(record.slice(9)) : undefined
  if (git && !gitAnchor) throw new Error('Cannot resolve Git anchor')
  return {
    root, gitRoot: git?.root, gitAnchor, commonDir: git?.commonDir ?? null,
    bindingPresent: markerExists(join(gitAnchor ?? root, bindingFile)),
    legacyKitPresent: markerExists(join(gitAnchor ?? root, '.projectAgents')),
  }
}

export function describeInstallBinding(root: string, marker: unknown, artifactStorage?: ArtifactStorage) {
  const target = inspectBindingTarget(root)
  if ((target.gitAnchor && target.gitAnchor !== target.root) || target.legacyKitPresent) {
    throw new Error('Installation requires the project anchor without a legacy kit')
  }
  if (!validProject(marker)) throw new Error('Invalid project binding')
  checkPaths(target.root, marker)
  return localRecord(target.root, target.commonDir, marker.projectId, artifactStorage)
}

export function resolveBinding(cwd: string, stateDirectory: string) {
  const canonicalCwd = realpathSync(cwd)
  if (!statSync(canonicalCwd).isDirectory()) throw new Error('Workspace cwd is not a directory')
  const git = gitLocation(canonicalCwd)
  let cursor = canonicalCwd
  while (cursor !== git?.root && !markerExists(join(cursor, bindingFile))) {
    if (markerExists(join(cursor, '.projectAgents')) || markerExists(join(cursor, '.git'))) return undefined
    if (dirname(cursor) === cursor) return undefined
    cursor = dirname(cursor)
  }

  const commonDir = cursor === git?.root ? git.commonDir : null
  const key = id(commonDir ?? cursor)
  const recordPath = join(stateDirectory, key + '.json')
  if (!existsSync(recordPath)) {
    if (markerExists(join(cursor, bindingFile))) throw new Error('Project needs a local binding')
    return undefined
  }
  const record: LocalBinding = JSON.parse(readFileSync(recordPath, 'utf8'))
  if (record.schemaVersion !== 1 || typeof record.root !== 'string' ||
      realpathSync(record.root) !== record.root || record.commonDir !== commonDir ||
      (commonDir ? gitLocation(record.root)?.commonDir !== commonDir : record.root !== cursor)) {
    throw new Error('Project needs rebinding')
  }
  const project = readProject(record.root)
  if (record.projectId !== project.projectId) throw new Error('Project binding identity changed')
  if (cursor !== record.root && markerExists(join(cursor, bindingFile)) &&
      readProject(cursor).projectId !== project.projectId) throw new Error('Workspace binding conflicts with its project')
  if (cursor !== record.root) checkPaths(cursor, project)

  return {
    project,
    key,
    scope: { projectId: project.projectId, workspaceId: id(project.projectId, commonDir, cursor) },
    root: cursor,
    anchor: record.root,
    artifactStorage: record.artifactStorage,
    runtime: record.runtime,
    cwd: canonicalCwd,
  }
}

// Migration precedes binding. Keep unavailable entries visible and verify each
// worktree against the same Git common directory before inspecting its files.
export function migrationWorktrees(cwd: string) {
  const canonical = realpathSync(cwd)
  const target = gitLocation(canonical)
  if (!target) return [{ root: canonical, head: null, available: true }]
  if (target.root !== canonical) throw new Error('Expected a worktree root')
  return runGit(target.root, ['worktree', 'list', '--porcelain', '-z']).split('\0\0').filter(Boolean).map(record => {
    const lines = record.split('\0')
    const root = lines[0].slice(9)
    const head = lines.find(line => line.startsWith('HEAD '))?.slice(5) ?? null
    let available = false
    if (lines[0].startsWith('worktree ') && isAbsolute(root) &&
        !lines.some(line => line === 'bare' || line.startsWith('prunable'))) {
      try {
        const location = realpathSync(root) === root && gitLocation(root)
        available = !!location && location.root === root && location.commonDir === target.commonDir
      } catch { /* Missing or inaccessible worktree. */ }
    }
    return { root, head, available }
  })
}

export function projectWorktrees(cwd: string, stateDirectory: string) {
  const binding = resolveBinding(cwd, stateDirectory)
  if (!binding) return []
  const git = gitLocation(binding.root)
  if (git?.root !== binding.root) return [{ root: binding.root, scope: binding.scope }]
  return runGit(git.root, ['worktree', 'list', '--porcelain', '-z']).split('\0\0').flatMap(record => {
    const lines = record.split('\0')
    const root = lines.find(line => line.startsWith('worktree '))?.slice(9)
    if (!root || !existsSync(root) || lines.some(line => line === 'bare' || line.startsWith('prunable'))) return []
    const candidate = resolveBinding(root, stateDirectory)
    if (!candidate || candidate.scope.projectId !== binding.scope.projectId) return []
    return [{
      root: candidate.root,
      scope: candidate.scope,
      branch: lines.find(line => line.startsWith('branch refs/heads/'))?.slice(18),
      head: lines.find(line => line.startsWith('HEAD '))?.slice(5),
      detached: lines.includes('detached'),
    }]
  })
}
