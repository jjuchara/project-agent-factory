import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sha256 } from './helm/release-archive.mjs'

const [destination, node, license, version, ...extra] = process.argv.slice(2)
if (!destination || !node || !license || !version || extra.length) {
  throw new Error('Usage: node scripts/build-helm-release.mjs <new-directory> <trusted-node> <node-license> <release>')
}
const root = fileURLToPath(new URL('..', import.meta.url))
const output = resolve(destination)
const write = (name, text) => writeFileSync(join(output, name), text, { flag: 'wx' })
mkdirSync(output)
const stage = mkdtempSync(join(tmpdir(), 'helm-release-'))
try {
  const bundle = join(stage, 'bundle')
  execFileSync(process.execPath, [join(root, 'scripts/build-helm-bundle.mjs'), bundle, resolve(node), version],
    { stdio: 'inherit' })
  const manifest = join(bundle, 'release.json')
  const { platform, release, nodeVersion } = JSON.parse(readFileSync(manifest, 'utf8'))
  const launcher = process.platform === 'win32' ? 'helm-project.exe' : 'helm-project'
  const docs = join(stage, 'docs')
  mkdirSync(docs)
  for (const name of ['helm-release', 'install-linux', 'install-macos', 'install-windows',
    'helm-installer', 'helm-legacy-migration', 'helm-release-acceptance', 'helm-analysis']) {
    copyFileSync(join(root, 'docs', name + '.md'), join(docs, name + '.md'))
  }
  copyFileSync(join(root, 'LICENSE'), join(stage, 'LICENSE'))
  copyFileSync(license, join(stage, 'NODE-LICENSE'))
  const goRoot = execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim()
  copyFileSync(join(goRoot, 'LICENSE'), join(stage, 'GO-LICENSE'))
  const archive = 'helm-' + release + '-' + platform.replace('/', '-') + '.tar.gz'
  execFileSync('tar', ['-czf', join(output, archive), '-C', stage,
    'bundle', 'docs', 'LICENSE', 'NODE-LICENSE', 'GO-LICENSE'],
  { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const digest = sha256(join(output, archive))
  write('manifest.json', JSON.stringify({
    schemaVersion: 1, release, platform, nodeVersion, archive, sha256: digest,
    manifestSha256: sha256(manifest), launcherSha256: sha256(join(bundle, launcher)),
    lockSha256: sha256(join(bundle, 'helm.lock.json')),
  }, null, 2) + '\n')
  write('SHA256SUMS', digest + '  ' + archive + '\n' + sha256(join(output, 'manifest.json')) + '  manifest.json\n')
  console.log(readFileSync(join(output, 'SHA256SUMS'), 'utf8'))
} finally {
  rmSync(stage, { recursive: true, force: true })
}
