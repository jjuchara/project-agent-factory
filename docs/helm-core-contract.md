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
