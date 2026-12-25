# HeLm legacy inventory and migration

Inspect the installed Factory separately from each generated project kit. Capture
the Factory version and installation source, provider registrations, cache
identity, and project-local activation. Presence of a marketplace or activation
file establishes an artifact; runtime diagnostics establish active registration.

For each generated kit, inventory the project slug, profile and generation-state
schema versions, installed workflow IDs, adapter artifacts, Git worktrees and
HEADs, and the ownership and digests of generated paths. Check paths against the
canonical workspace root before reading or hashing them. Report modified or missing
managed files and retain unknown ownership as an open item. Include AGENTS.md
blocks and project-owned context, memory, rules, testing evidence, and links in
the migration plan. Keep credentials and private contents out of inventory output.

The migration qualification set includes a base kit, an analyst-only BDD kit, a
full browser-testing kit, and one logical project with several worktrees. Include
repository-local Codex assets, Claude marketplace and registration, and the
optional OpenCode and DSH bridges. Account for kits with customized project-local
registration or missing standard entry points. Exercise ownership conflicts in
disposable copies before approving a live pilot.

Qualify the Claude-specific migration steps under the HeLm documentation
track, using local fixtures where applicable. See the [release acceptance
contract](helm-release-acceptance.md).

## Preview a migration

Run `helm-project project migrate plan` from a legacy worktree root or the
standalone project root. The equivalent global v1 request uses
`installer.migration-plan` with `input: {}`. Use the verified intended
target bundle to include its pin. The operation reads all worktrees of the
same Git common directory, including detached checkouts. No registration,
backup, approval, migration or removal is performed.

Review `worktrees` and the top-level conflicts before approving a
`planDigest`. The digest covers the serialized plan, including workspace
paths, HEADs, inventories and target runtime. Keep it local. A different
digest requires review. A blocked plan needs resolution. An
`awaiting-approval` plan still requires independent checks of the Factory
installation, provider caches, active registrations, permissions and sessions.

- The baseline uses generation state v1 and profile v1 or v2. Compare recorded
  and actual SHA-256 digests and review managed file changes, missing files,
  mismatched slugs, unsafe paths and target collisions. Files inside the kit
  outside the generation inventory default to byte preservation. Preserve
  modified seeds and historical evidence. Review only the marked AGENTS.md
  block, whose digest is separate from the file digest.
- Review the proposed destination, manifests, command aliases, BDD routes,
  registration paths and local settings. Shared skill paths need a single
  cutover. Registration evidence records presence and digests. Live status
  remains unverified. Check custom registrations and external references
  separately. Text files expose up to 128 byte offsets of the literal
  legacy folder name and a flag for common URL schemes. No link is opened.
- Recheck the approved snapshot under an exclusive lock before any write.
  Back up files, modes, registrations, settings and the runtime binding.
  Journal each change. Keep branding, runtime activation and schema changes
  separate. Test the new registration in isolation before switching routes.
  Roll back only owned changes and verify restored access, hashes and links.
  Retire legacy registrations under separate approval after a fresh session
  verifies memory and workflows and the old jobs and sessions finish.

The scanner rejects symlinks and special files. A missing or unsafe inventory,
an inaccessible worktree, a file over 64 MiB or a kit exceeding the traversal
limits (20,000 paths and 64 path components) blocks approval. The report
contains local paths and digests. Do not publish it as a public artifact.

## PAF 0.1.0 baseline

The legacy maintenance branch is `release/paf-legacy`. The annotated tag
`paf-v0.1.0` resolves to `d33b1327f1b96fb70c213be35d97de94848c55bc`. Keep that
tag immutable and retain it throughout the migration.

Use a clean checkout of the tag from a repository that contains the refs.
Set `repository` to the local Factory checkout until the refs are published.

```bash
git clone --single-branch --branch paf-v0.1.0 "$repository" paf-legacy
cd paf-legacy
git rev-parse HEAD
npm ci
npm test
npm run validate
npm run validate:claude
```

Use the official Codex plugin validator for the checked-out source. A clean
local clone passed all 61 tests, the Factory and platform validators, and a
read-only inspection of a disposable project. For host installation and
recovery, follow the platform instructions in the tagged checkout using the
same tag. Keep activation scoped and approved. Verify published-tag download
and live installation during release acceptance.

## Apply and reverse a migration

Use the same verified offline launcher and binding directory throughout.
Run the preview at the main worktree. A bundled preview includes the
deployment paths and hashes. Review the new standalone binding, the
compatibility link and every worktree before granting approval. Existing
bindings, mixed BDD capabilities, a reserved legacy runtime directory or
occupied deployment paths prevent the cutover. With OpenCode enabled and its local bridge present, the
only supported existing configuration is a single `plugins` entry in
`.opencode/opencode.jsonc` pointing to the absolute legacy bridge or exactly
`../.projectAgents/activation/opencode`. Migration preserves this file.
Additional keys, plugins and other relative paths require review.

Run `helm-project project migrate apply` from the anchor with
`{"approvedPlanDigest":"<planDigest>"}` on stdin. The local CLI rechecks
the inventory under the binding lock, saves private copies and a journal
under `bindings/installs`, and moves each kit to `<slug>-helm`. A relative
directory link (a junction on Windows) keeps the original path usable.
The anchor owns the new marker, lock, profile, blueprint and rendered
documents under `runtime/`. Legacy files keep their paths within the kit.
The BDD execution profile can use the compatibility link only when it
resolves to the migrated directory. Repeating a completed plan verifies
the recorded files. No provider is activated or retired by migration.

Verify project status in each workspace, review Git changes and test fresh
provider sessions before publishing anything. Keep the launcher and
journal available. To reverse a completed or interrupted move, undo later
updates and separately remove new registrations first. With explicit
rollback approval run `helm-project project migrate rollback` with the
original digest in the same stdin format. Changed additions or foreign
links require manual review. The original directory, including subsequent
user edits, moves back. Private backup copies are retained.

Run `npm run test:helm:migration` with Node and Go on disposable copies.
Supply `HELM_TEST_CODEX`, `HELM_TEST_OPENCODE` (2.4.1), and
`HELM_TEST_DSH_NODE_MODULES` (0.2.3-alpha.2) for local native discovery.
The smoke covers a previously loaded legacy specification module, linked
worktrees, analysis and software kits, two renderers with the same project
blueprint, compatibility routes and rollback. Claude uses the documented
project skill route and local digest checks. No model submission is needed.

The migration smoke also stages the replacement Codex skills in a separate
worktree before retiring the two matching legacy paths on a disposable copy.
It checks deactivation, conflict handling and reactivation of all four
adapters. The [removal procedure](helm-installer.md#deactivate-a-workspace-adapter)
only covers registrations created with local ownership evidence.

## Existing-project pilot acceptance

Use a private clone without a remote and a linked worktree for a reversible
pilot. Preserve the current working changes in one copy. Before recording
the baseline, retain the supported relative bridge and retarget absolute provider paths in each copy to that copy's
own bridge. Verify its provenance before loading it. Compare the migration
preview from both worktrees and stop on any difference or conflict.

Check the private backup against the inventory, project identity and
distinct workspace identities, memory, links, file modes, and BDD
specification parsing. Verify command discovery in fresh provider processes.
After rollback, compare the entire preview and each workspace's tracked
file hashes, modes and link targets with its own baseline. Verify the source
checkout independently. A successful rehearsal leaves production registration
retirement and permanent rollout subject to separate approval.

The 2026-12-14 macOS ARM64 pilot passed on an existing analysis kit with
two worktrees. Each exposed ten skills through Codex 0.177.4 and OpenCode
2.4.1, with ten OpenCode commands. HeLm parsed 41 scenarios in 21 feature
files per worktree. Claude followed the documented route with local checks.
DSH was disabled for this kit. All 2,258 tracked paths per checkout matched
after rollback. This run covered discovery and parsing without model turns
or business scenario execution.
