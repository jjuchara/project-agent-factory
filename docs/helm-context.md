# HeLm Discovery and Context

## Discovery

Run `helm-project agents discover` from a bound workspace. The result
contains installed provider executables, Git worktree roots, scope IDs,
branches, HEADs and detached state. A managed host can also supply history
and live process metadata, plus approved sessions with current registrations
and native capabilities. Discovery filters session metadata by worktree and
publishes addressable endpoints separately. A standalone CLI has no
managed registrations. It returns `open-session-in-workspace` when no
addressable endpoint is available.

An endpoint lease binds its opaque ID to the provider, instance, native
session, activation, project, and workspace. The managed adapter derives
effective cwd from the current provider session and checks its canonical
worktree root on selection and before posting. The host supplies and revokes
registrations. It keeps the registry, transport credentials, and delivery
journal in trusted local state.

## Context v1

Use the scoped `context.export` and `context.validate` operations through
`helm-project request`. Export takes `{draft, previous?}` with the previous
package required for a new revision. Validation takes the complete package.
The result is `{valid: true, package}` or `{valid: false, issue}`.
Exports are returned as JSON for an explicit caller-controlled write.

The draft requires revision, creation and expiry times in Unix milliseconds,
source and target scopes, provenance with author and source ID, goal, and
evidence. Optional fields carry request, agreed scope, checkpoint, completed
work, decisions, remaining work, constraints, historical approvals,
verification, unknowns, and checkout state. Scope stays within a single
logical project. Every revision after the first adds a parent digest and
retains the source and target from the previous revision.

Package IDs are SHA-256 digests over the canonical v1 draft envelope.
Exports are limited to 128 KiB and a seven-day lifetime. Workspace-file
references contain relative paths and SHA-256 fingerprints. The standalone
CLI checks files inside the source worktree and limits reads to 8 MiB per file.
External references are HTTPS links with neither embedded credentials nor query
parameters. Heuristics screen common token and private-key patterns. Include
only approved context and evidence. Historical instructions and approvals
carry provenance and leave the receiving host's current authority in force.

## Managed delivery

Use `deliverContext` with an approved target selection, current native
adapter, explicitly granted target authority, deadline and a local
`deliveryJournal`. The journal reserves the delivery ID before transmission
and stores a receipt without the context body. Concurrent or repeated delivery
IDs reference the reserved attempt. A conflicting payload or target is
rejected. A time limit during send leaves an `unknown` receipt and suppresses
replay. Codex receipts also retain the native turn ID. The handoff message
asks the receiver to acknowledge the exact delivery ID. The acceptance probe
checks that ID in assistant output from the corresponding native turn. For a busy target the caller must have the matching non-interrupting
queue capability or explicitly select a steer validated against the current turn ID.

| Receipt | Evidence |
| --- | --- |
| `queued` | The native transport admitted the message to its queue |
| `delivered` | The native transport acknowledged the delivery operation |
| `accepted` | The managing adapter supplied separate acceptance evidence |
| `rejected` | Scope, policy, lifecycle, or an explicit transport refusal prevented delivery |
| `unknown` | The send may have reached the native transport and the outcome is unconfirmed |

## Native coverage

| Provider route | Evidence and available fallback |
| --- | --- |
| Codex CLI 0.174.0 App Server | GPT-6.2-Sol returned the exact delivery ID through the selected native turn over stdio. Neither sibling thread received it. A second loopback WebSocket client attached to the already open managed thread and read the preserved dialogue and plan. New threads began with empty history. A standalone TUI needs an explicitly approved connection or a new managed thread in the intended worktree. |
| OpenCode V2 2.4.1 loopback HTTP | The adapter verified the native session's `location.directory` and admitted the Codex package with `resume:false`. A separate native prompt with no marker in its text received the exact delivery ID from DeepSeek V4 Pro. Both sibling sessions were checked. A second client retained pending context in a previously opened managed session. Use a registered session in the authorized local server. [OpenCode V2 Session Contract](https://github.com/anomalyco/opencode/blob/v2.4.1/specs/v2/session.md) |
| Claude Code 2.1.334 managed streaming | The isolated CLI profile reports an authentication error. Native managed identity is supported by the provider-level probe. Use a newly authorized managed CLI or SDK session in the selected worktree. HeLm registration and model delivery remain outside the first stand. |
| DeepSeek Harness 0.2.3-alpha.2 in-process Cordis | The native probe distinguishes a disposed agent from a replacement with the same session ID. An approved new activation can create a fresh Cordis agent in the intended worktree. Existing external or independently created agents require a confirmed integration route. |

The two existing Herdr test tabs answered distinct direct prompts with
GPT-6.2-Sol on Codex 0.174.0 and DeepSeek V4 Pro on OpenCode 2.4.6.
This establishes model availability in those tabs. Treat them as
unregistered sessions until their native endpoints have been verified.
The managed Codex attachment test used loopback WebSocket on macOS.
Managed OpenCode reconnect used the pinned version and local HTTP.
VS Code, other operating systems, and integration-specific live orchestrator
state remain release qualification. The managed smoke preserves a synthetic
plan and dialogue in Codex and pending context in OpenCode. See the
[release acceptance matrix](helm-release-acceptance.md).

## Verification commands

The native smoke uses disposable Git worktrees and loopback access. The
default mode uses an isolated profile and a local synthetic Responses stub.
Set `HELM_ACCEPT_ATTACH=1` to verify a second managed connection.

```bash
node tests/helm-context.native.smoke.mjs /path/to/codex-0.174.0 /path/to/opencode-2.4.1
HELM_ACCEPT_ATTACH=1 node tests/helm-context.native.smoke.mjs /path/to/codex-0.174.0 /path/to/opencode-2.4.1
```

Live checks use the configured Codex account and a temporary Git project.
The signed-in Codex profile retains its synthetic thread records. The
cross-provider command uses the separately authorized configured OpenCode
installation to export only its DeepSeek integration over a local process
pipe. The pinned process imports that integration into a temporary profile.
The harness cleans up the pinned profile on exit.

```bash
node tests/helm-context.native.smoke.mjs /path/to/codex-0.174.0 --live-codex
node tests/helm-context.native.smoke.mjs /path/to/codex-0.174.0 /path/to/opencode-2.4.1 /path/to/configured-opencode
```

Set `HELM_ACCEPT_DELIVERY=1` on the live cross-provider command to check
busy Codex and OpenCode sessions, a deleted OpenCode endpoint and a retry
after a lost response. The probe sends a real marker to a separate disposable
OpenCode inbox, withholds its acknowledgement and repeats the identical
delivery. Both results must be `unknown` with exactly one send attempt.
The busy checks require an active model turn when the second delivery
arrives. Record a missed busy window separately from a confirmed policy failure.

If a managed endpoint changes from idle to busy between resolution and
the final pre-send check, the journal records a rejection with reason
`busy`. Completion or replacement of the selected turn yields `stale-turn`.
Neither transition posts a message. Retrying the same delivery returns
the recorded reason. The local Codex probe holds the synthetic response
until it observes the busy refusal. The live probe logs each repeat
inspection and whether the original turn has completed.

For live OpenCode, first check the selected inbox and both sibling inboxes.
The prompt contains no marker. Join text parts within a single assistant
message and require the complete delivery ID. Check all three histories
after acknowledgement. After 60 unsuccessful polls, distinguish an active
session (`still-running`), missing assistant text (`no-assistant-text`) and
different output (`marker-mismatch`). A model error fails immediately.
Diagnostics report only the outcome and elapsed time, excluding response
text, credentials and provider error details.
