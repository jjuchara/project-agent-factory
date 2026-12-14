# HeLm project installer

The read-only preflight runs from the selected project directory and reports
the platform and architecture, Git root and anchor when present, existing
binding or legacy kit, and executable candidates found on the absolute
entries in `PATH`. Clean installation targets the main Git worktree root or
the selected non-Git directory. Existing installations are routed to update
or migration. Use the [read-only migration plan](helm-legacy-migration.md#preview-a-migration)
for a legacy `.projectAgents` kit. An approved migration preserves the old
path through a compatibility link and isolates new rendered files under
`runtime/`. CLI discovery reports file presence and executable access.

To prepare a manual blueprint, send `installer.analysis-preview` through the
v1 JSON request entry point with `input: { request, blueprint }`. The request
contains the selected `slug`, `sources` and interview `answers`. The output
contains the `proposal` and its `approvalDigest`. The installer host can also
obtain these from a completed [analysis job](helm-analysis.md). Present the
proposal for approval before reusing its digest.

With that approval, send `installer.preview` with these input fields:

| Field | Meaning |
| --- | --- |
| `request`, `proposal`, `approvedDigest` | Exact analysis inputs, proposal and approved digest |
| `projectId` | Stable ID allocated by the installer for the new project |
| `bddExecution` | Optional boolean. Enables both `test` and `test.execution`, independently of job orchestration. Defaults to off. No dependency, browser, MCP or CI installation. |
| `bddSpecification` | Optional boolean. Set to `true` to include the `test` service for specification operations in the approved installation plan. Defaults to off. |
| `mode`, `jobLimit` | `standalone` or `orchestration`. Orchestration requires a positive integer job limit |
| `providers` | Selected native providers from Codex, Claude, OpenCode and DSH, using lower-case IDs |
| `artifacts` | Optional `externalRoot` and `section`, or an empty object for local defaults |

The preview rechecks source freshness and shows the draft bindings, enabled
services, kit path, artifact write scope, path conflicts, and a separate
approval requirement per provider. The project includes discovery and context,
and orchestration also enables execution. The kit path uses `<slug>-helm`.

## Approve and apply a file plan

From the verified `helm-project` launcher, send `installer.plan` as a
read-only JSON request with `input: { settings }`. Use the same settings as
preview. The runtime renderer provides the basic project workflows for help
and status. The installer adds the approved blueprint with source provenance,
the installation profile and a portable project lock. The plan shows the
bundle source and release, and every destination, byte count and SHA-256,
including the project marker and machine-local binding. An existing kit or
destination conflict requires resolution before planning.

For development outside the bundle, the installer also accepts explicit
renderer test output as `files: [{ path, text }]` in plan and apply. These
relative kit paths use forward slashes. This route produces an unpinned test
installation. The bundled launcher uses its own renderer.

Show the plan for explicit approval. Run `helm-project project install apply`
with `{ settings, approvedPlanDigest }` on stdin after approval. Keep
the supplied inputs for recovery. The explicit local CLI route grants the
write effect for this operation. The ordinary `helm-project request` route
remains read-only. File plan approval covers creation of the listed files and
the installation journal and receipt under the machine-local binding state.

Apply recomputes the plan, verifies source freshness, and records the
approved intent before publishing project files. It writes complete files
without replacing existing destinations. The local binding is written after
the kit and the project marker is written last. Repeat the same approved
apply after an interrupted process. Matching files are reused, conflicting
files stop the operation, and each successful replay returns the same
receipt. The write requires filesystems with hard-link support and exclusive
control of the project and binding roots while the installation runs.
Terminated writers can leave hidden `.pending-*` files that the operator
can remove after confirming the writer has exited.

The receipt verifies the local binding and reports `awaiting-user`,
with each provider awaiting separate approval. The project lock pins the
bundle manifest, blueprint and rendered files. The machine-local record
also pins the canonical directory of the bundle. Bound CLI operations
check the active bundle and the project lock. Linked worktrees inherit
the pin from their anchor. Native activation and fresh-session verification
follow separate routes.

## Activate Codex in a worktree

From the target worktree, use the pinned launcher to run
`helm-project project install activation-plan codex`. The preview requires
a completed file-installation receipt that selected Codex. It shows the two
project-local paths under `.agents/skills`, their hashes, any conflicts and
the worktree-scoped digest. The skills invoke the read-only HeLm help and
status commands through the pinned launcher.

After explicit approval, run `helm-project project install activate codex`
with `{ "approvedPlanDigest": "…" }` on stdin from the same worktree. The
operation creates missing skill files, reuses exact matches and stops on
conflicts. This route does not write Codex account configuration, hooks or
trust settings. It writes a separate workspace receipt with
`awaiting-verification`. A linked worktree inherits the installation and
runtime pin. Activate in each worktree that needs local skill registration.

Use a fresh Codex session in the worktree to check discovery of
`<slug>-help` and `<slug>-status`. For the local automated discovery check,
set `HELM_TEST_CODEX` to an absolute executable path before running
`npm run test:helm:bundle`. The App Server probe uses an isolated profile
and checks discovery in the project, a linked worktree and an unrelated
directory. It submits no model turn. Use `HELM_TEST_CODEX_LIVE` with an
authorized local Codex executable to run a fresh GPT-6.2-Sol workflow on a
disposable project and verify the actual `project status` command result.

## Activate OpenCode V2, DSH or Claude Code

The same preview and apply commands accept `opencode`, `dsh` and `claude`.
Each provider gets its own approval digest and workspace receipt. This
activation registers the baseline `<slug>-help` and `<slug>-status` workflows.

| Provider | Project-local route |
| --- | --- |
| OpenCode V2 | A native slash-command plugin and project skill directory under `.opencode`. Existing project config files are reported as conflicts and preserved. |
| DeepSeek Harness | A workspace-scoped Cordis module and a machine-local overlay. The receipt includes the explicit `web --patch` launch arguments. |
| Claude Code | Project skills under `.claude/skills`. Qualification uses the documented route and local file checks. |

The bundle smoke accepts an absolute OpenCode 2.4.1 executable via
`HELM_TEST_OPENCODE` and a disposable DeepSeek Harness 0.2.3-alpha.2
dependency tree via `HELM_TEST_DSH_NODE_MODULES`. Use a supported DSH Node
version for its probe. Native discovery checks the project and linked
worktree and excludes an unrelated project. OpenCode uses a loopback
server and temporary configuration. OpenCode 2.4.1 lists both skills and
slash commands in the main and linked worktrees. A local command handler
check verifies that it adds a skill to the intended session and rejects a
foreign worktree. The DSH probe resolves the overlay through the native
launcher, checks skill discovery and isolation, and verifies that unloading
the overlay module revokes its registrations. Neither probe starts a model turn.

Claude Code documents the project skill directory in its
[Agent Skills overview](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview).

## Platform entry points

Use the entry point shipped with the verified offline bundle for
[macOS](install-macos.md), [Linux and Unix](install-linux.md), or
[Windows](install-windows.md). Each passes the installation commands and
approved request inputs to the pinned launcher in the selected directory.

## Update a pinned installation

Retain both trusted offline bundles in separate directories. Run the following
commands from the installation anchor. Both manifests must declare the same
platform and version 1 of the manifest, protocol and update contract
(`updateVersion`). Earlier bundles, changes to the managed path set and schema
transitions require a separate migration plan.

1. Use the **target** launcher for `project update check` and
   `project update plan`. Review the source and target bundle identities,
   file paths, hashes and actions. These commands perform no writes.
2. After approval, run `project update apply` with the target launcher.
   Supply `{"approvedPlanDigest":"<planDigest>"}` on stdin. A changed input
   requires a fresh review. Repeating the approved operation on the exact
   resulting installation returns `current`.
3. Run `project update verify` with the target launcher. Confirm project
   status in each worktree. Existing provider registrations stay in place.
   Activation receipts are scoped to the workspace, provider and manifest.
4. To reverse a completed update, use the **source** launcher for
   `project update rollback`. If check reports `recovery-required`, use
   the source launcher for `project update recover` to restore the snapshot.
   Approve each action separately and supply the original plan digest in
   the same stdin format. Keep the plan and both launchers available.

The installer serializes writers per local binding. Under `bindings/installs`
it retains a digest-bound snapshot of both file sets and completion receipts.
A pending journal identifies an interrupted operation. Replacement uses a
verified temporary file beside each destination. The binding switches last.
A partial update can temporarily prevent normal project commands. Recovery
rejects bytes outside the recorded file versions. Keep the machine-local
directory private. Do not edit the kit during an update.

Only unchanged managed files, the project lock, installation receipt and
local binding can be replaced. The blueprint, profile and marker are checked
as preconditions. Seed files, user blocks, data and provider files remain
untouched. No downloads, data migration, provider restart or bundle deletion
occur. Hosts must retain pinned bundles for active jobs and sessions.

## Deactivate a workspace adapter

Run `helm-project project install removal-plan <provider>` with the pinned
launcher in the selected workspace. Review the provider, scope, files,
conflicts and plan digest. After separate approval, pass
`{"approvedPlanDigest":"<removal plan digest>"}` on stdin to
`helm-project project install deactivate <provider>`.

Activation records a local ownership proof only for files it creates.
Removal requires the matching activation receipt and checks each file's
content, device, inode and birth time. A prior installation without proof,
an identical pre-existing file, a replaced file or a local edit requires
manual review. The operation removes owned files and their local records.
It leaves directories, project data, other worktrees and pinned bundles
in place. After interruption review a new plan for the remaining files.

Check discovery in a fresh session. Existing processes can keep cached
registrations until restarted. Reconnect through the normal activation
preview and approval. Explicitly review legacy routes separately. Never
retire them solely because a new registration file exists.
