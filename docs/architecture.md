# Architecture

The successor [HeLm core and distribution contract](helm-core-contract.md) defines the boundaries for the new runtime.

Project Agent Factory has three strict boundaries.

## Factory runtime

The factory can be installed as a Codex, Claude Code, OpenCode V2 or DeepSeek Harness plugin. It contains the interview skill,
schemas, safety rules, deterministic renderer, validators, and update workflow. It contains no
project-specific facts, commands, MCP servers, industries, or coding assumptions. Optional model
settings are isolated in platform adapters.

## Approved blueprint

The conversational skill turns user answers, observed repository structure, and supplied documents
into a source register and project blueprint. Facts are classified as user-confirmed, observed,
inferred, or unknown. The user approves this layer before writes.

## Documentation preflight

`project-docs-prepare` and the deterministic `inspect-docs` command sit between lightweight project
inspection and the approved blueprint. The command emits a bounded read-only map containing paths,
formats, sizes, modification times, hashes, Markdown headings and links, exact duplicate groups,
possible orphans, issues, and scored reading routes. Document bodies are omitted. Non-Markdown,
binary, and oversized files remain metadata-only.

Routes and scores are discovery hints, not authority decisions. The map is not persisted in the
target project automatically and does not replace the user-approved source register. Moving,
renaming, merging, indexing, archiving, or deleting source documents belongs to a separate
project-scoped apply operation with an exact preview and explicit approval.

## Generated project kit

The generated `.projectAgents` directory contains the project profile, evidence index, context,
rules, memory, logical catalogs, shared hook scripts, and the Claude Code plugin. The Codex adapter
renders repository-local skills under `.agents/skills`, agent definitions under `.codex/agents`, and
lifecycle configuration in `.codex/hooks.json`. It does not render or install a Codex marketplace
plugin because Codex plugin installation is user-scoped. The Claude Code adapter retains its
manifest, local marketplace, plugin skills and agents, and local-scope installation bootstrap.
The kit is autonomous and versioned with the target project.

The generated Claude bootstrap pins every Claude CLI subprocess to the target repository root. A
missing marketplace is added with `--scope local`, and the generated plugin is always installed in
that local scope even when the bootstrap is invoked by absolute path from another directory. An
older installation of the same plugin at user or project scope is reported and removed only as a
separately approved migration action.
On Windows the bootstrap invokes the native `claude.exe` on PATH. It passes
arguments directly so project paths with spaces or shell characters reach the CLI intact.

Lifecycle hooks are Node.js modules invoked with `node`, rather than shell scripts. The Codex hook
command walks upward from the session working directory to find `.projectAgents`, so it also works
when Codex starts in a nested project directory. This keeps generated Codex and Claude Code startup
hooks portable across Windows, macOS, and Linux. The Codex adapter also generates a guarded `Stop`
hook that blocks completion once to require the explicit `project-learn` workflow; the workflow
itself retains its existing evidence and write approvals.

The generated Claude plugin version uses deterministic SemVer build metadata derived from the
approved blueprint. A material blueprint change therefore produces a new Claude cache identity
without inventing a release version. Codex consumes repository files directly and has no generated
plugin cache identity.

When `.codex/hooks.json` already exists before generation, the factory preserves its description
and non-factory hook groups while adding the generated `SessionStart` and `Stop` groups. After the
file enters generation state, later manual changes are reported as managed-file conflicts.

Claude subagents receive an explicit tool list derived from logical capabilities. Read-only roles
have only `Read`, `Grep`, and `Glob`; write and shell tools are added only when declared. Nested
delegation is disabled inside Claude plugin subagents because its plugin contract has no equivalent
project-specific child-agent allowlist.

## Ownership model

- `managed`: deterministic output; updated only if its current hash matches generation state.
- `seed`: initial context, docs, and memory; preserved after creation.
- `block`: a marked section inside root `AGENTS.md`; merged only with explicit approval.

This separation prevents template upgrades from erasing project knowledge.

## Optional BDD capabilities

Capability selection is explicit and independent of project kind. The declarative pack catalog
expands dependencies deterministically and rejects cycles. `bdd-specification` is the reusable core;
`browser-testing` depends on it and adds execution. A legacy explicit `browser-testing` selection
therefore produces the complete set without duplicate files or workflows.

The deterministic importer, conversion and approval checks, bundle validation and
route table live in `services/test/specification`. The HeLm catalog and the bundled
analyst CLI share these modules. The compatibility exports under `scripts/testing`
keep existing consumers working. Semantic review and questions remain in the workflow.

The specification layer contains `<slug>-bdd-spec`, a committed bundled parser/validator,
registry/manifest schemas and references under `.projectAgents/testing`. It needs Node.js only in
the target repository. The bundle contains MIT-licensed Cucumber and Ajv components with generated
notices. Specification bundles and normalized features are project-owned rather than generation
state entries.

The opt-in `services/test/execution` layer shares infrastructure, result import,
input fingerprinting and coverage code between the HeLm catalog and the generated
execution CLI. Its routes require both `test` and `test.execution`. The catalog
keeps one shared data validation route. The existing specification module export
of the pure coverage calculation remains available to older execution clients.

The execution layer contains autonomous helpers, contracts and references under `.projectAgents/testing`.
The separate test-infra workflow creates project-owned profile/test infrastructure only after a
concrete preview and approval. Test specs, fixtures and evidence are outside managed factory output.
`bdd-tests` accepts only a validated bundle or an immutable GitLab reference with full commit SHA;
network/auth remains a separate boundary. Playwright-bdd compiles project-owned features/steps into
derivative specs. Test Agents support exploration and diagnosis through specialized MCP, without
adopting the upstream healer's skip/fixme policy.
See [browser testing](browser-testing.md) for ownership, execution and verification boundaries.

The bdd-specification layer includes an agent-only human-to-technical converter and a deterministic check-bdd gate. The gate validates conversion schema, source hashes, readiness categories, traceability and Gherkin; it does not call an LLM or certify semantic truth. New bundles carry conversion and analyst approval evidence bound to exact scenario signatures. Legacy bundles remain compatible.

## OpenCode V2 adapter

The optional `opencode.enabled` switch adds `.projectAgents/opencode` without changing existing
platform selection. Workflow skills use the same renderers as Codex/Claude; `skills.json` binds
public project-slug IDs to their source files. V2 command transforms call `session.prompt` with the
matching `{ id }` skill attachment, preserving user text, files, existing skills and delivery mode.
No command template shell substitution is used. Factory registration retains the original
`skills/<factory-skill>/SKILL.md` path, so its relative CLI locator remains valid.

The native package exports `{ id, setup }`, the structural value returned by the V2 SDK's identity
`Plugin.define`. No SDK dependency installation is required in the target kit. The package registers
skill/command transforms and a `session.hook('context', ...)`, using V2 APIs only. See the official
[server plugin contract](https://opencode.ai/docs/build/plugins/server/). Baseline is 2.4.1.

Activation is separate: project-owned seed files in `.projectAgents/activation/opencode` register
an inert-until-activated package, forward setup to managed runtime when present, and retain the
JSONC bootstrap. Bootstrap adds one package entry in `.opencode/opencode.json(c)` and links
`.opencode/agents/<slug>` to managed agent definitions. Native recursive discovery yields IDs
`<slug>/<logical-agent-id>`. Linking a directory allows role additions/removal to follow managed
updates without rewriting activation. JSONC edits preserve unrelated bytes and comments. Conflicts
stop before mutations. Activation updates use explicit check/write, independently of kit generation.
Windows uses an NTFS junction with an absolute target. Unix platforms use a relative
directory symlink. Disconnect the activation before moving a Windows checkout, then
reactivate it at the new location.

Managed removal uses the existing generation-state hash checks, retaining activation seeds and
project knowledge. A bridge whose runtime was removed returns without registering capabilities;
the dangling agent link contributes no definitions. Disconnecting the bridge/link is a separate
bootstrap `--disable` operation. Re-enabling the adapter reuses preserved activation. Activation
scripts themselves are project-owned; any future bootstrap migration needs an explicit reviewed edit.

The context hook reads `session.get({sessionID}).location.directory` for every event, canonicalizes
paths and excludes unrelated directories, nested Git repositories/kits and symlink escapes. It does
not infer session ownership from `ctx.location`. It loads shared rules/navigation and memory index
and reminds the user to invoke learn explicitly. Completion is never blocked by this adapter.

2026-11-24 verification: 54 unit/regression tests, factory validation, the official Codex validator
(rust-v0.150.0), Claude validation and diff whitespace checks pass. Native OpenCode 2.4.1 smoke
passes factory/kit loading, help/status/learn registration, namespaced agents, nested discovery,
neighboring-project isolation, managed adapter removal, inert bridge reload and explicit disconnect.
Commands' skill attachments and context-hook session isolation have regression coverage. No model
or OpenCode MCP was invoked; this smoke does not establish conversational acceptance. Claude's
icon/OS-metadata notices remain advisory. No real user-project activation or release was performed.

2026-11-27 pre-commit verification: all 54 tests, factory validation, Claude validation, the
official Codex rust-v0.150.0 validator and whitespace checks pass again. The local Codex validator
was byte-compared with its official versioned source. Claude's icon/OS-metadata notices remain
advisory; `.DS_Store` is not tracked by Git. The current native smoke stops before discovery because
installed OpenCode is 2.4.2 and the smoke requires exactly 2.4.1. The successful 2.4.1 evidence above
is historical; compatibility with 2.4.2 is not established by this run. Model/MCP execution remains
unverified.

## DeepSeek Harness adapter

The fourth, opt-in adapter isolates native Cordis APIs in `scripts/dsh`. The Factory entrypoint
in `dsh/` retains original skill resource paths; generated kits copy the runtime and shared
workflow output beneath `.projectAgents/dsh` and remain independent of the Factory.
The provider and prompt context use the effective session workspace; roles use native presets,
allow masks and a monotonic guard. Delegation requires the preset registry and independent spawn.
Activation seeds and explicit overlay/bootstrap are separate from managed runtime and generation.
No user profile, dependencies or integrations are changed by generation. See [dsh](dsh.md)
for exact permissions, baseline, lifecycle and the limits of native smoke evidence.

## HeLm stage 1

The successor runtime is organized under `core/runtime-core`,
`core/platform-adapter-core` and `core/launcher`. It provides an independent
operation protocol, workspace binding and offline runtime bundle. Legacy PAF
commands continue to use their existing entry points. The implementation and
test entry points are documented in the [HeLm core contract](helm-core-contract.md).

## HeLm managed execution

The execution service owns profile validation, scheduling and the job journal.
Platform adapters own native session creation and termination evidence. The
process adapter receives explicit launch configuration from its managing host.
See [managed execution](helm-execution.md) for the bridge and recovery contract.
