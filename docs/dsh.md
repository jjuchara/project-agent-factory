# DeepSeek Harness adapter

The opt-in dsh adapter supports Factory-host skill discovery and autonomous generated kits.
The exact baseline is **0.2.3-alpha.2**; upstream is a developer preview with breaking changes.
Its Node requirement is `^24.22.3 || >=26.13.1`. The Factory's existing Node minimum is unchanged;
only running native dsh requires the upstream range. No dsh dependency is installed in this repository
or in generated projects.

## Generation and discovery

An approved blueprint may include `"dsh": { "enabled": true }`. Missing or disabled selection
adds no dsh artifacts. Shared renderers feed managed `.projectAgents/dsh` skills, runtime and role
definitions. The kit does not import this Factory checkout. Update/removal uses the existing
generation-state hash checks, preserving project knowledge and activation seeds.

dsh also discovers `.agents/skills` independently. Factory opt-in controls the additional adapter;
it does not disable the platform's native discovery of existing repository skills.

The Factory's native Cordis plugin registers the original `skills/<id>/SKILL.md` resource paths,
preserving the relative CLI locator. Project skill providers filter both catalog and load by cwd.
Context uses `workingDirectory.get(session)`, canonicalizes directories and context files, and
excludes neighboring projects, nested Git repositories/kits and symlink escapes. Rules, navigation
and memory are refreshed during native prompt assembly. Learn is explicit with a reminder; no
blocking completion hook is installed.

## Roles and permissions

When native `agentPresets` and `subagents` services exist, roles register as
`<slug>-project-kit/<logical-role>` presets. `<slug>_project_kit_delegate` (hyphens replaced by
underscores) selects an independent native `spawn` child, preserving native cancellation and
result delivery. Parent allowlists and read-only/disabled delegation policies are enforced;
model settings inherit from the parent. Unknown roles and backends without independent preset
support are rejected. Without those optional services, skills/context work and named delegation
is unavailable. The Web composition provides them; a base/headless composition may not.

Roles use native allow masks and a monotonic execution guard. Read/search map to `read`,
`read_image`, `glob`, `grep`; writable roles may additionally use declared `write`, `edit`,
`apply_patch`, `bash`, `pwsh`, subject to native approval. Read-only roles deny write/shell even
when their logical capability list includes shell. Unknown tools, generic native delegation,
MCP/web tools and late scoped capabilities are denied. Native PTC transport cannot grant an
undeclared end capability. This is tool policy in a trusted host, not an OS sandbox; additional
platform policy may further restrict it. Browser-testing does not automatically enable MCP tools.

## Activation

`node scripts/dsh-plugin-init.mjs --check` previews a Factory overlay in
`$DSH_HOME/factory-overlays` (default `~/.dsh/factory-overlays`). After separate approval,
`--write` creates it and reports `web --patch <absolute-path>` launch arguments. `--directory`
overrides the overlay directory. The script never launches dsh or rewrites a profile.

Generated kits use their project-owned `.projectAgents/activation/dsh/bootstrap.mjs` in the same
way, defaulting to a separate file under `.dsh`. Only an absent or byte-identical owned overlay
can be written/removed. Modified files and user-created symlink paths cause a conflict before
mutation; macOS `/tmp` and `/var` system aliases are accepted.

Both `dsh/` and a generated activation directory declare a native bundle with an exact
`engines.dsh` baseline. A separately approved `dsh plugin --profile <profile> add <absolute-path>`
can link that checkout instead. These bundles reference their adjacent checkout/kit files; they
are not standalone npm publication packages. Installation changes the selected profile and is
never implied by generation or overlay creation.

Managed adapter removal leaves an inert activation bridge on reload. To remove its overlay,
preview `--disable --check`, separately authorize `--disable --write`, and omit that `--patch`
argument on later launches. A native profile installation needs separate removal through dsh.
Already running sessions retain native registrations until unload/restart. Profiles, hooks,
credentials, browser setup, package installation and MCP remain separate approval boundaries.

## Verification

`npm test` includes dsh regressions. Native smoke is opt-in and requires a separately installed
baseline in an isolated prefix and a supported Node:

```sh
DSH_NODE_MODULES=/path/to/isolated/node_modules /path/to/supported/node tests/dsh.smoke.mjs
```

`npm run test:dsh` invokes the same script when the current Node satisfies the upstream range.
No packages are installed by the smoke. It writes fixtures/evidence only under the OS temporary
directory, mounts real Cordis registries, sessions, presets and tool execution, checks source
locators, help/status/learn discovery, workspace isolation and role denials, and calls the native
CLI with `web --dump-config --patch`. It also checks unload, removal, inert reload and disconnect.
The default run uses a local fixture adapter to exercise one-time write approval,
independent child jobs, message isolation, cancellation and activation revocation.
Leave `DSH_LIVE_CREDENTIALS_FILE` unset for this run. Only for a separately approved
live check, set it to the path of a DSH credential store. This adds a network request
to DeepSeek Official using `deepseek-flash` and verifies the correlated child result.
Neither mode starts a web server or MCP, or exercises conversational init/update.

2026-11-27: native smoke passed on dsh 0.2.3-alpha.2 / Node 24.22.3. Temporary evidence:
`paf-dsh-smoke-ho7EQD/report.json` and `dump-config.txt`. The final smoke also verifies that
base-composition skills work without delegation services and writable calls fail closed without
an approval answerer. All 61 unit/regression tests, Factory validation, Claude validation,
the official Codex validator rust-v0.150.0 and `git diff --check` passed. Claude's existing
icon/OS-metadata notices are advisory; `.DS_Store` is untracked. No user profile was activated.

The pre-commit rerun passed the same 61 tests, validation gates and native smoke; fresh temporary
evidence is `paf-dsh-smoke-Gq7SpX/report.json` and `dump-config.txt`. Model/MCP acceptance remains open.

Upstream contracts: [plugin API](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/index.md),
[bundle/profile installation](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.md),
[tool restrictions](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/tools/README.md),
[native presets](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/preset/agent-preset-registry/README.md).
