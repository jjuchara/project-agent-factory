import { isAbsolute } from 'node:path'

export type BundlePin = { root: string, release: string, manifest: string }
export type InstalledRuntime = BundlePin & { projectLockSha256: string }

// The launcher replaces these values after verifying the bundle. As with the
// launcher binary itself, the Node process and its host environment are trusted.
export function launchedBundle(env: NodeJS.ProcessEnv): BundlePin | undefined {
  const {
    HELM_VERIFIED_BUNDLE_ROOT: root,
    HELM_VERIFIED_BUNDLE_RELEASE: release,
    HELM_VERIFIED_BUNDLE_MANIFEST: manifest,
  } = env
  if (root && isAbsolute(root) && release && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(release) &&
      manifest && /^[a-f0-9]{64}$/.test(manifest)) return { root, release, manifest }
}

export function sameBundle(expected: BundlePin, actual: BundlePin | undefined) {
  return actual !== undefined && expected.root === actual.root &&
    expected.release === actual.release && expected.manifest === actual.manifest
}
