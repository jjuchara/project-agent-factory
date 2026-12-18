# HeLm release candidates

## Verify and unpack

Obtain the exact version and host architecture from an approved source.
Obtain the expected archive SHA-256 independently through a trusted channel.
A matching checksum from the same download only detects accidental corruption.
Verify before extracting or executing anything. Use a new permanent directory
on a local filesystem. Keep the archive for recovery.

On macOS set ARCHIVE to the absolute archive path, EXPECTED to the trusted
lowercase digest and DEST to a new absolute path. On Linux use sha256sum
in place of shasum -a 256. Both require tar with gzip support.

```sh
(
  set -u
  actual=$(shasum -a 256 "$ARCHIVE") || exit 1
  test "${actual%% *}" = "$EXPECTED" || exit 1
  mkdir "$DEST" || exit 1
  tar -xzf "$ARCHIVE" -C "$DEST"
) && export BUNDLE="$DEST/bundle"
```

In PowerShell 7 set $Archive, $Expected and $Dest to the same inputs.

```powershell
$ErrorActionPreference = 'Stop'
if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne $Expected) { throw 'Digest mismatch' }
New-Item -ItemType Directory -Path $Dest | Out-Null
tar.exe -xzf $Archive -C $Dest
if ($LASTEXITCODE) { throw 'Extraction failed' }
$Bundle = Join-Path $Dest 'bundle'
```

Continue only after success. Select the absolute project root as PROJECT
or $Project. Follow [macOS](install-macos.md), [Linux](install-linux.md)
or [Windows](install-windows.md) and the [installer protocol](helm-installer.md).
Review the analysis, plan and each activation separately. Verify project status
in a fresh session. No system Node or npm is needed for the launcher.

For an existing .projectAgents kit, stop at migration preflight. Use the
[legacy setup and migration guide](helm-legacy-migration.md) for the pinned
PAF checkout, inventory, approvals and rollback. Preserve the old registrations
until discovery succeeds. For an interrupted install repeat the identical
approved apply. For updates keep both bundle directories and the local
binding records. Follow [update recovery](helm-installer.md) with the original
approved digest. Restore a missing bundle from the verified original archive
at its original location. Rebuilding a version can produce different bytes.

## Build and qualify a local candidate

From the Factory checkout with locked development dependencies, Go, tar and
a trusted standalone Node executable for this host, supply its matching license.
Use a fresh output directory and a distinct version for each candidate.

```sh
npm ci
node scripts/build-helm-release.mjs "$OUT" "$NODE" "$NODE_LICENSE" 1.0.0-rc.2
npm run test:helm:bundle -- "$ARCHIVE" "$EXPECTED"
```

Use the archive name from manifest.json and the digest recorded by the trusted
build. SHA256SUMS covers the archive and external manifest. The manifest also
pins the launcher, internal release manifest and lock. Discard incomplete
outputs. Retain accepted bytes under their digest. Never replace a candidate
in place. The smoke uses disposable projects and a second local fixture build
for update and rollback. Run it on the matching host. Publication requires
separate approval and [release acceptance](helm-release-acceptance.md).

## RC.3 build branch

Pushes to `rc/helm-1.0.0-rc.3` run the [package workflow](../.github/workflows/helm-rc3.yml)
on Ubuntu 24.04 and Windows Server 2022 x64 with Node 24.22.3 and Go 1.25.2.
The read-only job uploads each archive, manifest and checksum list after
the bundle smoke passes. Build macOS arm64 separately using the local
procedure above. Download each job artifact into a separate directory.
For publication prefix each external manifest with the archive stem and
combine the checksums using the published filenames. Verify those files
after download. The workflow does not publish releases or run live providers.
Windows Server results cover packaging only. Keep desktop qualification
in the [acceptance matrix](helm-release-acceptance.md).
On Windows the smoke uses a dedicated canonical temporary directory for project bindings.
