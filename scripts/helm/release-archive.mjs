import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'

export function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

// The expected hash must come from a trusted channel outside the archive.
export function unpackCandidate(archive, expected, destination) {
  if (!/^[a-f0-9]{64}$/.test(expected ?? '') || sha256(archive) !== expected) {
    throw new Error('Release archive digest mismatch')
  }
  mkdirSync(destination)
  execFileSync('tar', ['-xzf', archive, '-C', destination])
}
