# HeLm managed execution

A managing host registers job profiles with a trusted route and JSON schemas
for task input and result. The host owns the private journal directory and one
concurrency limit shared by the workspaces it manages. The CLI remains read-only.

The managing bridge publishes `jobs.submit`, `jobs.status`, `jobs.cancel`
and `jobs.recover` from the scoped operation catalogue. It binds any parent
job identity to the calling session before exposing those operations.

## Job contract

- Submit `{ requestId, profile, deadline, input }` against host-derived
  workspace authority. The deadline is Unix time in milliseconds, at most
  120 seconds in the future. The encoded submission may contain up to 128 KiB.
- Submission needs the `spawn` and `delivery` effects plus `jobs.manage`
  and `jobs.profile:<profile>`. Status and result need `read` and
  `jobs.manage`. Cancel and recovery need `spawn` and `jobs.manage`.
  The selected route receives the workspace root from the current binding.
- The managing host issues an independent job ID. A route receives a v1
  package with both correlation IDs, scope, profile, deadline, cwd and task
  input. The host supplies a parent job ID only for authorized nested calls.
  A child uses its own slot and its deadline may not exceed its parent's.
- A completion attests that the managed work has stopped. It supplies both
  IDs, an exit code or null, an error flag and optional output. Success
  requires an exit code of zero, a clear error flag and schema-valid output.
  Output is data and is capped at 128 KiB.
- A controlled process uses the fixed absolute executable, argv and
  environment supplied by the host. It receives JSON on stdin and returns
  one JSON object with both IDs, error flag and output on stdout. The host
  observes the exit code and requires process close. Use this route only
  for processes whose close proves termination of all job work.
- A native route supplies equivalent completion evidence through its own
  transport. It implements its provider's native role and fresh-session
  boundary. The host registers a profile only when the route can enforce
  the approved scope, tools, isolation and lifecycle.

## Queue and recovery

The host persists `queued` before admitting a request and `running` before
invoking its route. Jobs wait in submission order for a slot. A nested job
can wait while its parent owns a slot. Expiry applies while queued and
running. Cancel and timeout abort the route and cancel queued descendants.
Running descendants receive the same stop request.

A stop request may be followed by `unknown` until the route confirms exit.
An ambiguous transport or correlation failure also produces `unknown`.
These jobs retain their slots. Cancellation provides no rollback. A
correlated route completion releases the slot, including on a reported job
error or invalid output. Route exceptions represent uncertainty.

A repeated submission with the same serialized request and parent in the same
workspace returns its existing record. A different submission using that
request ID conflicts. The journal stores a fingerprint instead of the input.
Schema-valid output is stored, so keep the journal inside approved artifact
storage. One host owns the directory at a time. On restart it fails interrupted
queued jobs and preserves uncertain running jobs and their slots. A provider
recovery callback may inspect the original job and confirm a completion.
Recovery never invokes the launch route.

Provider-backed permission, isolation and lifecycle acceptance is tracked
separately for each route under the [release acceptance contract](helm-release-acceptance.md).
Run `node --test tests/helm-execution.test.mjs` for the host contract, including
a synthetic local subprocess and a controlled native-route fixture.

## Provider routes

| Route | First-stand coverage |
| --- | --- |
| Codex 0.174.0 App Server | Fresh ephemeral thread with read-only sandbox, verified cwd and structured output. Cancellation waits for the correlated terminal turn after `turn/interrupt`. A local model stub verifies that shell, edit, native delegation, web and MCP are absent from the restricted tool catalogue. The live model check uses GPT-6.2-Sol. |
| OpenCode V2 2.4.1 | Fresh session with deny-all permissions on a dedicated loopback server. The route checks `location.directory` and empty history, then polls session activity and the final assistant result. It confirms the native interrupt and exit from the active set. DeepSeek V4 Pro passed the live round trip. With `HELM_ACCEPT_JOBS=1`, the model-free native smoke also checks read-only permissions, child `parentID` and directory, and edit permission for one selected resource with a second resource denied. The permission endpoint returns decisions without editing files. |
| DeepSeek Harness 0.2.3-alpha.2 | Independent Cordis `spawn` with a host-selected preset and a same-workspace parent. The route awaits activation disposal. A local model fixture verifies cancellation, tree-scoped messaging, revocation and one-shot approval for a writable fixture. The live result passed with the official `deepseek-flash` route. |
| Claude Code 2.1.334 | Documentation-backed print route using bare mode, no session persistence, no built-in tools and strict empty MCP configuration. It verifies provider exit, result type, error flag and correlated `structured_output`. Fixture verified. The baseline uses [documentation-based acceptance](helm-release-acceptance.md) for Claude. |

The Claude bare route takes provider authentication from the host's explicit
environment. Bare mode does not use subscription OAuth or the system keychain.
Fresh native subagents use a separate task prompt. The SDK route for write
approval requires path checks and a one-shot `canUseTool` decision before use.
See the [CLI reference](https://code.claude.com/docs/en/cli-reference),
[programmatic mode](https://code.claude.com/docs/en/headless),
[subagent context rules](https://code.claude.com/docs/en/sub-agents) and
[SDK permissions](https://code.claude.com/docs/en/agent-sdk/permissions).

`HELM_ACCEPT_JOBS=1` enables the job checks in
`tests/helm-context.native.smoke.mjs`. Pass the pinned Codex and OpenCode
binaries for the isolated local probe. An additional configured OpenCode
binary selects the model-backed probe. The DSH check uses `tests/dsh.smoke.mjs`
with `DSH_NODE_MODULES`; `DSH_LIVE_CREDENTIALS_FILE` selects a host-approved
DSH credential store for the live check. Each provider run uses synthetic data.

The [installer analysis host](helm-analysis.md) uses this execution API for pre-installation blueprint analysis.

### Runtime lifetime

When the workspace resolver supplies an installed runtime, the manager copies
its pin into the private job journal at submission. Queued work, child jobs
and recovery use the original pin. The host still rechecks workspace scope
before launch. Trusted routes receive the pin on their ticket and must honor
it for the job lifetime. Public job receipts omit the local runtime path.
