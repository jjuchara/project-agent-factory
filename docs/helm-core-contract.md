# HeLm core and distribution contract

## Boundaries

Implement the new core in TypeScript. The runtime core owns schema validation,
the operation catalogue and its effects, project and workspace identity, dispatch,
and diagnostics. The platform adapter core defines the capability, session identity,
lifecycle, and addressed delivery contract implemented by each provider adapter.
Provider SDKs and terminal or editor integration stay in their adapters.

Every installation includes project binding, help and diagnostics, discovery, and
Context. Execution is selected for managed job launch. The BDD service is opt-in.
Existing PAF generators, adapters, and BDD entry points remain available through
compatibility boundaries until their migrations are verified.

## Binding and lock

| Record | Required information |
| --- | --- |
| Project binding | Schema version, stable project ID, slug, enabled services, mode, relative project paths |
| Project lock | Schema version, HeLm release, digests for runtime, services, adapters, templates, and approved blueprint |
| Local binding | Workspace ID and verified canonical paths, with Git common directory identity for Git worktrees |
| Release manifest | Artifact digests, dependencies, supported provider/protocol/schema versions, and migration paths |

For Git projects, a new worktree inherits the logical project binding from its
common directory while retaining its own workspace and effective cwd. A non-Git
project binds to the explicitly selected root. A nested binding defines a separate
project. Moving a root requires explicit rebinding. Keep host paths and secrets
out of tracked records.

## Runtime and compatibility

Ship the launcher and pinned Node runtime for each target OS and architecture.
The launcher resolves an exact digest in the local artifact store or an offline
bundle. The offline bundle contains the same launcher, runtime, manifest, lock,
and required blobs. It runs without a Factory checkout, system Node, or network
access. Provider processes retain their own runtime prerequisites. Operations
normally run in short-lived processes. A provider can supply a long-lived
bridge for routes that require one.

Release the core, services, and adapters together initially. Identify artifacts
by release SemVer and digest. Version the CLI protocol and each stored record
schema independently. Reject an unsupported major before performing side effects.
Publish pre-1.0 incompatibilities with an explicit migration preview. Keep active
sessions on their pinned runtime and apply data migrations through an approved
operation.

## Operation protocol

A request carries the protocol version, request ID, operation, project and
workspace scope, and input. A response carries a structured result or a machine
error. Operations declare read, write, delivery, or spawn effects. Both the core
and the adapter enforce scope before an effect. Delivery receipts distinguish
transport acknowledgement, context acceptance, and job completion.

## Stage 1 implementation

The TypeScript modules in `core/runtime-core` define the v1 wire schemas,
catalogue and binding resolver. `core/platform-adapter-core` publishes native
descriptors from the same catalogue and verifies provider, instance, session,
activation, project, workspace, effects and capability against the current
session. Provider transports integrate against this contract in later stages.

A v1 request uses integer `protocolVersion: 1` and `schemaVersion: 1`, a
`requestId`, an `operation`, and explicit `input`. Project operations require
`scope: { projectId, workspaceId }`. Global operations omit scope. Success
contains a `result`. Failure contains an `error.code`, and the response
echoes a valid request ID when available. The catalogue validates input and
scope against the trusted caller, checks every declared effect and required
capability, and validates the serialized result. The CLI grants read access.

### Project binding records

The tracked marker is `.helm-project.json`. It contains `schemaVersion`,
`projectId`, `slug`, `mode`, `services` and a `paths` map of relative paths.
Each path must remain inside the project when resolved in the effective
worktree. The machine-local state directory defaults to
`~/.helm-project/bindings`. A trusted host can override it through
`HELM_BINDINGS_DIR`.

For an approved bind or rebind, `describeBinding(root)` returns a `key` and a
machine-local `record` with `schemaVersion`, `projectId`, canonical `root`,
and canonical `commonDir` or null. It also returns the anchor scope for
preview. The optional `artifactStorage` records approved machine-local
storage settings. The installer owns writing
`<key>.json` to the local state directory. Linked worktrees inherit the
anchor record even when a branch lacks the marker. The workspace ID includes
the canonical worktree root, so sessions must obtain a new scope after a
move. A moved anchor or changed project identity requires an explicit
rebind. Nested markers and Git roots create their own binding boundaries.

`project status` also reports the effective [artifact storage](helm-artifacts.md)
and write scope without creating directories.

### Local bundle and launcher

Build on the target platform with Go 1.20 or later, the repository's Node
development dependencies, and an explicitly selected trusted Node executable
for the target platform. Use a fresh output directory.

```bash
node scripts/build-helm-bundle.mjs /path/to/new-bundle /path/to/node 0.1.0-alpha.1
node scripts/build-helm-bundle.mjs /path/to/project-bundle /path/to/node 0.1.0-alpha.1 \
  --blueprint /path/to/approved-blueprint.json /path/to/renderer.mjs
```

The bundle contains the native `helm-project` launcher, Node, the bundled CLI,
a release manifest, and a lock. Additional artifact files are bundled under
their lower-case basenames. The lock pins the manifest and each artifact by
SHA-256. When a blueprint is supplied, its exact bytes contribute a digest
to the generation ID together with the manifest digest. Changes to bundled
renderer or runtime bytes therefore change the generation ID. Only the
blueprint digest is included.

Invoke the launcher by the approved bundle path. It validates the pinned
manifest, platform, protocol, and every listed artifact before execution.
The project continues to use that bundle path until the installer changes
the pin. Treat the launcher, lock, and containing directory as trusted local
installation state. Digests establish integrity relative to the selected
lock. Keep projects and untrusted processes from replacing that state.

From the current project directory, run `helm-project help` or
`helm-project project status`. For headless use, pipe one JSON envelope to
`helm-project request`. The CLI emits one JSON response on stdout and uses
exit status 1 for an operation error. The launcher reports verification
errors on stderr with exit status 2.

Run `npm test` for the protocol, scope, and CLI contracts, and
`npm run test:helm:bundle` for the standalone launch, generation identity,
and tamper checks. The bundle smoke needs Go to build its temporary fixture.

## Discovery and context services

Stage 2 adds project-scoped discovery, context export and validation, plus a
managed-host delivery API with a local receipt journal. See the
[Discovery and Context contract](helm-context.md).

## Managed execution

Stage 3 adds the managing host's [job contract](helm-execution.md), including
profile validation, controlled process launch, a native route interface and an
execution journal. Provider integration determines which profiles can be offered.

An installation made through the verified bundled launcher records its
manifest and canonical bundle directory in the machine-local binding. The
project kit carries a portable lock. Project operations return
`runtime-pin-mismatch` when invoked through a different bundle and
`binding-invalid` if the installed lock has changed. Linked worktrees
inherit the bundle through their anchor. Explicit local project update
commands can run from another verified launcher to inspect or switch a pin
and recover a partial transaction. The manifest field `updateVersion: 1`
declares support for this two-launcher workflow. See the [installer contract](helm-installer.md).
