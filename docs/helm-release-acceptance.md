# HeLm 1.0 release acceptance

This contract defines the qualification runs for HeLm 1.0. The existing PAF
release continues to follow its current installation and verification contracts.

## Required environments

| OS | Terminal | Herdr | VS Code | Native DSH |
| --- | --- | --- | --- | --- |
| macOS 27.0.1 arm64 (26A434) | zsh in a standalone terminal | Herdr TUI 0.9.5 local pane | VS Code 1.150.0 integrated terminal | DSH web and Cordis overlay |
| Linux/Unix, first reference host Ubuntu 24.04 LTS x86_64 | Bash in a standalone terminal | Herdr TUI 0.9.5 local pane | VS Code 1.150.0 integrated terminal | DSH web and Cordis overlay |
| Windows, 10 22H2 and 11 25H2 x86_64 | PowerShell 7 in a standalone terminal | Herdr TUI 0.9.5 native local pane | VS Code 1.150.0 integrated PowerShell 7 | DSH web and Cordis overlay |

All 12 cells are required. Windows uses one installer and guide. Run the same
suite in all four environments on both Windows versions, with the same
observable behavior. Record the exact OS build, architecture, shell, host version,
and package source for each run. Qualify additional Linux/Unix builds separately.

Use Codex CLI 0.174.0 through App Server stdio, Claude Code 2.1.334 through
managed CLI streaming, OpenCode V2 2.4.1 through local HTTP, and DeepSeek Harness
0.2.3-alpha.2 through managed launch in Terminal, Herdr, and VS Code. Use the DSH
Cordis composition and local overlay in the native DSH column. Use Node 24.22.3
for initial DSH qualification. Version changes require recording and re-running
the affected acceptance checks.

## Checks and evidence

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
(`passed`, `failed`, `blocked`, or `unverified`). A required cell must reach
`passed` before publication. Upstream documentation and isolated adapter smoke
results can guide the runs. Live acceptance supplies the release evidence.
