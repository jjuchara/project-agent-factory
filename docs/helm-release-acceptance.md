# HeLm 1.0 release acceptance

This contract defines the qualification runs for HeLm 1.0. The existing PAF
release continues to follow its current installation and verification contracts.

## Verification schedule

Complete development and verify macOS, Linux/Unix, and Windows on ARM64 in
the applicable environments. x86-64 runs are optional during development
and do not gate development tasks.

Before uploading the release candidate (RC), run the required Ubuntu 24.04 LTS
and Windows 10 22H2 checks on separate x86-64 machines. Windows 11 25H2
x86-64 is optional for RC upload. After upload, verify the candidate's SHA-256
and run all four Windows 11 checks against that artifact for final HeLm 1.0
acceptance. Each result qualifies only the environment actually exercised.

A separate full-system x86-64 guest may qualify under emulation. Label the
result as emulated and record the hypervisor version, host architecture,
guest OS build, virtual CPU configuration and memory. Running an x64 binary
inside an ARM64 guest does not qualify the x86-64 OS. Keep all required
environments and checks. Record emulator limitations as blockers except
for the three deferred RC checks below.

For a full-system emulator, set `HELM_ACCEPT_EMULATED=1` when running
`tests/helm-context.native.smoke.mjs`. The smoke logs this setting and allows
120 seconds each for OpenCode startup, session creation (`POST session`)
and explicit model startup (`POST session/:id/prompt`) after queue acknowledgement.
Codex `initialize` and `thread/start` each get 120 seconds. Other RPCs keep their ten-second limit.
The Codex attach check retries the local App Server WebSocket connection
up to 1200 times at 100 ms intervals in emulation (30 attempts otherwise).
Codex warmup turns also get 2400 polling attempts at 50 ms intervals.
Other HTTP calls retain their five-second limit. Delivery, cancellation,
receipts and runtime adapters are unchanged. Record the guest configuration
separately since the flag does not detect the host architecture.

## Required release environments

| OS | Terminal | Herdr | VS Code | Native DSH |
| --- | --- | --- | --- | --- |
| macOS 27.0.1 arm64 (26A434) | zsh in a standalone terminal | Herdr TUI 0.9.5 local pane | VS Code 1.150.0 integrated terminal | DSH web and Cordis overlay |
| Linux/Unix, first reference host Ubuntu 24.04 LTS x86_64 | Bash in a standalone terminal | Herdr TUI 0.9.5 local pane | VS Code 1.150.0 integrated terminal | DSH web and Cordis overlay |
| Windows, 10 22H2 and 11 25H2 x86_64 | PowerShell 7 in a standalone terminal | Herdr TUI 0.9.5 native local pane | VS Code 1.150.0 integrated PowerShell 7 | DSH web and Cordis overlay |

The RC covers four environments each on macOS, Ubuntu and Windows 10
(12 combinations). Track the four Windows 11 runs separately as `unverified`
until tested after upload. Windows uses one installer and guide.
Run the same suite on both Windows versions, with the same
observable behavior. Record the exact OS build, architecture, shell, host version,
and package source for each run. Qualify additional Linux/Unix builds separately.

Use Codex CLI 0.174.0 through App Server stdio, OpenCode V2 2.4.1 through local HTTP, and DeepSeek Harness
0.2.3-alpha.2 through managed launch in Terminal, Herdr, and VS Code. Use the DSH
Cordis composition and local overlay in the native DSH column. Use Node 24.22.3
for initial DSH qualification. Version changes require recording and re-running
the affected acceptance checks.

For Claude Code 2.1.334, qualify installation, discovery, execution, permissions,
and migration against version-appropriate documentation and any applicable
local checks without a model. Record the route and limitations as `documented`.
Live Claude runs and authentication are optional follow-up evidence. The
documentation track satisfies the Claude portion of the stage and release gates.

## Checks deferred until the RC is available on test hosts

The following three checks do not block RC upload. Once the RC is available,
verify its SHA-256 and repeat these checks on x86-64 hosts without CPU
emulation. Keep the earlier results until each rerun has its own evidence.

| Host | Deferred check |
| --- | --- |
| Windows 10 22H2 | DSH Web skill response, marker and denied write in Read Only mode |
| Ubuntu 24.04 LTS | OpenCode permission assignment and completion of the live VS Code run |
| Windows 10 22H2 | PowerShell 7 startup and live run in the VS Code terminal |

All other applicable checks on these hosts remain required before RC upload.

## Checks and evidence

For live routes, use the checks below. For Claude, document the same behaviors
and identify which ones were exercised locally.

1. In every cell, verify clean installation, repeat installation and recovery,
   discovery in a fresh session, help/status, and project and worktree isolation.
2. Check routing with two sessions in one cwd and a third in a different worktree.
   Deliver a unique marker to the selected session. Verify that the other sessions
   receive nothing and that wrong-workspace and stale endpoints are rejected.
   Record busy, timeout, receipt, and retry outcomes.
3. For each exposed execution route, verify model receipt, scoped task execution,
   result and cancellation as claimed. Check allowed reads, denied writes and
   shell in read-only roles, approved writable operations, cross-worktree denial,
   and any advertised job limit. Record attach, MCP, or bridge results in each
   cell where the integration is offered.
4. Start with Codex-to-Codex and Codex-to-OpenCode on macOS arm64. These starter
   runs cover the selected routes and the complete matrix remains the release gate.

Record the HeLm artifact identity, machine and runtime versions, provider and
operation, expected and observed outcomes, evidence reference, and status
(`passed`, `failed`, `blocked`, `unverified`, or `documented`). Before final release,
each required cell must have `passed` for its applicable live routes and
`documented` for its applicable Claude routes. Link the provider documentation
and local check results in the Claude entry.

## Provisioning the qualification hosts

Use a desktop session for Herdr and VS Code. Use Git and the pinned
provider binaries above. Node 24.22.3 includes npm for building the
fixture. The checkout needs a Go toolchain to build the launcher. Hosts
that receive a prebuilt bundle can run that bundle without Go or system
Node. The DSH probe still requires its pinned Node runtime and isolated
Cordis dependencies.

On Windows, use PowerShell 7 and an NTFS workspace. On Ubuntu, use Bash.
Use isolated test profiles for model-backed tests and keep credentials in
their provider stores. The available installer guides are
[macOS](install-macos.md), [Linux and Unix](install-linux.md), and
[Windows](install-windows.md).
