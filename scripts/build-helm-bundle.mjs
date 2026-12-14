import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const root = fileURLToPath(new URL('..', import.meta.url))
const [destination, node, release, ...options] = process.argv.slice(2)
const hasBlueprint = options[0] === '--blueprint'
const blueprint = hasBlueprint ? options[1] : undefined
const inputs = hasBlueprint ? options.slice(2) : options
const nodeName = process.platform === 'win32' ? 'node.exe' : 'node'
const launcher = process.platform === 'win32' ? 'helm-project.exe' : 'helm-project'
const targetOS = { darwin: 'darwin', linux: 'linux', win32: 'windows', freebsd: 'freebsd' }[process.platform]
const targetArch = { x64: 'amd64', arm64: 'arm64' }[process.arch]
const installer = {
  darwin: 'install-macos.sh', linux: 'install-linux.sh', freebsd: 'install-linux.sh', windows: 'install-windows.ps1',
}[targetOS]
const reserved = new Set([nodeName, launcher, installer, 'runtime.cjs', 'runtime.cjs.legal.txt', 'release.json', 'helm.lock.json'])
const names = inputs.map(path => basename(path).toLowerCase())
if (!destination || !node || !targetOS || !targetArch || (hasBlueprint && !blueprint) ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(release ?? '') ||
    new Set(names).size !== inputs.length ||
    names.some(name => !/^[a-z0-9][a-z0-9._-]*$/.test(name) || reserved.has(name))) {
  throw new Error('Usage: node scripts/build-helm-bundle.mjs <new-directory> <trusted-node-binary> <release> [--blueprint <approved-blueprint>] [artifacts...]')
}

const output = resolve(destination)
mkdirSync(output)
let staging
try {
  staging = mkdtempSync(join(dirname(output), '.helm-bundle-'))
  copyFileSync(resolve(node), join(staging, nodeName))
  chmodSync(join(staging, nodeName), 0o755)
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(NODE_|DYLD_|LD_)/i.test(name)))
  const nodeVersion = execFileSync(join(staging, nodeName), ['--version'], { encoding: 'utf8', env }).trim()
  const [major, minor] = nodeVersion.slice(1).split('.').map(Number)
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(nodeVersion) || major < 20 || (major === 20 && minor < 10)) {
    throw new Error('Node 20.10 or later is required')
  }
  buildSync({
    entryPoints: [join(root, 'core/runtime-core/cli.ts')],
    outfile: join(staging, 'runtime.cjs'),
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20.10',
    legalComments: 'linked',
  })
  execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-o', join(staging, launcher), './core/launcher/main.go'], {
    cwd: root,
    env: { ...process.env, GOOS: targetOS, GOARCH: targetArch, CGO_ENABLED: '0', GOTOOLCHAIN: 'local' },
    stdio: 'inherit',
  })
  copyFileSync(join(root, 'scripts', 'helm', installer), join(staging, installer))
  if (targetOS !== 'windows') chmodSync(join(staging, installer), 0o755)
  for (const [index, path] of inputs.entries()) copyFileSync(resolve(path), join(staging, names[index]))
  const hash = bytes => createHash('sha256').update(bytes).digest('hex')
  const digest = path => hash(readFileSync(join(staging, path)))
  const artifacts = Object.fromEntries(readdirSync(staging).sort()
    .filter(name => name !== launcher)
    .map(name => [name, digest(name)]))
  const writeJSON = (name, value) => writeFileSync(join(staging, name), JSON.stringify(value, null, 2) + '\n')
  writeJSON('release.json', { schemaVersion: 1, protocolVersion: 1, updateVersion: 1, release, platform: targetOS + '/' + targetArch, nodeVersion, artifacts })
  const manifest = digest('release.json')
  const blueprintDigest = blueprint ? hash(readFileSync(resolve(blueprint))) : undefined
  const generation = blueprintDigest ? {
    blueprint: blueprintDigest,
    id: hash(manifest + ':' + blueprintDigest),
  } : undefined
  writeJSON('helm.lock.json', { schemaVersion: 1, release, manifest, artifacts, generation })
  // Publish the lock last so an interrupted build cannot launch a partial bundle.
  for (const name of [launcher, ...Object.keys(artifacts), 'release.json', 'helm.lock.json']) {
    renameSync(join(staging, name), join(output, name))
  }
} catch (error) {
  rmSync(output, { recursive: true, force: true })
  throw error
} finally {
  if (staging) rmSync(staging, { recursive: true, force: true })
}
