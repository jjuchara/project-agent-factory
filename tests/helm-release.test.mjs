import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { sha256, unpackCandidate } from '../scripts/helm/release-archive.mjs'

test('release extraction checks the external digest before writing and refuses reuse', t => {
  const root = mkdtempSync(join(tmpdir(), 'helm candidate '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const archive = join(root, 'fixture.tar.gz')
  const dest = join(root, 'new destination')
  writeFileSync(join(root, 'launcher'), 'original')
  execFileSync('tar', ['-czf', archive, '-C', root, 'launcher'])
  const digest = sha256(archive)
  for (const invalid of [undefined, '', '0'.repeat(64)]) {
    assert.throws(() => unpackCandidate(archive, invalid, dest), /digest mismatch/)
    assert.equal(existsSync(dest), false)
  }
  unpackCandidate(archive, digest, dest)
  assert.equal(readFileSync(join(dest, 'launcher'), 'utf8'), 'original')
  assert.throws(() => unpackCandidate(archive, digest, dest), { code: 'EEXIST' })
  appendFileSync(archive, 'tampered')
  assert.throws(() => unpackCandidate(archive, digest, dest + '-changed'), /digest mismatch/)
  assert.equal(existsSync(dest + '-changed'), false)
})
