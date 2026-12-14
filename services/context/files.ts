import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

const limit = 8 * 1024 * 1024

function scanWorkspaceFile(root: string, ref: string, maxBytes: number, capture?: (bytes: Buffer) => void) {
  try {
    const path = realpathSync(resolve(root, ref))
    const suffix = relative(root, path)
    if (suffix.split(sep).join('/') !== ref) return undefined
    if (isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + sep)) return undefined
    const descriptor = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const before = fstatSync(descriptor)
      if (!before.isFile() || before.size > maxBytes) return undefined
      const buffer = Buffer.alloc(64 * 1024)
      const hash = createHash('sha256')
      let bytes = 0
      for (let size = readSync(descriptor, buffer); size > 0; size = readSync(descriptor, buffer)) {
        bytes += size
        if (bytes > maxBytes) return undefined
        const chunk = buffer.subarray(0, size)
        hash.update(chunk)
        capture?.(chunk)
      }
      const after = fstatSync(descriptor)
      if (bytes !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return undefined
      return hash.digest('hex')
    } finally {
      closeSync(descriptor)
    }
  } catch {
    return undefined
  }
}

export function workspaceFingerprint(root: string, ref: string) {
  return scanWorkspaceFile(root, ref, limit)
}

export function workspaceFileSnapshot(root: string, ref: string, maxBytes: number) {
  const chunks: Buffer[] = []
  const sha256 = scanWorkspaceFile(root, ref, maxBytes, chunk => { chunks.push(Buffer.from(chunk)) })
  if (sha256) return { sha256, bytes: Buffer.concat(chunks) }
}
