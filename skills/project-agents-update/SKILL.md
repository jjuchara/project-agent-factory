---
name: project-agents-update
description: Use when updating, reconfiguring, or migrating an existing .projectAgents kit without losing project-owned knowledge.
---

# Update an existing project kit

1. Resolve the factory root from this skill's source locator
   (`<factory-root>/skills/project-agents-update/SKILL.md`); do not rely on a `PLUGIN_ROOT` shell
   variable. Run `<factory-root>/scripts/project-agents.mjs validate-kit` before analysis and report
   modified or missing managed files.
2. Read `.projectAgents/project-profile.json`, `generation-state.json`, the evidence index, and the
   user's requested change. Do not repeat the entire initialization interview.
3. Inspect only evidence affected by the change. Keep facts classified as confirmed, observed,
   inferred, or unknown.
4. Show a blueprint diff: roles, workflows, permissions, sources, requested/effective/implicit
   capability packs, exact added/removed logical skills and managed paths, migrations, preserved
   project-owned artifacts, and unresolved conflicts.
5. Require approval before writing. Run `generate` without `--write`, then apply the approved plan.
6. Seeded context, docs, and memory are project-owned and must be preserved. Never replace them with
   newer templates. Update them only as explicit project edits with provenance.
7. Do not use `--force-managed` unless the user has seen and approved every overwritten path.
8. When migrating a legacy kit, remove unchanged managed Codex marketplace/plugin/bootstrap files
   through the normal generation-state plan and replace them with repository-local `.agents/skills`
   and `.codex/hooks.json`. Stop if any stale managed file was modified.
9. Validate the kit after generation. Codex requires a new project session and hook trust, not a
   generated plugin install. If the old Codex plugin is still installed in user configuration,
   report its exact ID and obtain separate approval before removing the plugin or marketplace.
10. For Claude Code, run the generated bootstrap with `--check` first. The bootstrap must execute
    from the target repository root, add a missing marketplace with `--scope local`, and always
    install the generated plugin with `--scope local`. Install or update it only if generated Claude
    content changed and the user separately authorizes that configuration update.
11. Inspect `claude plugin list --json` for older installations of the same plugin ID at `user` or
    `project` scope. A new local installation does not authorize or remove them. Report their exact
    scope and project path, then obtain separate approval before running an exact scoped uninstall.

## Optional browser-testing capability

Never infer packs from `project.kind`. Offer `bdd-specification` for the analyst-owned GitLab
requirements repository; it adds `<slug>-bdd-spec` and the bundled specification core only. Offer
`browser-testing` for the code repository; it implicitly depends on `bdd-specification` and adds
`<slug>-test-infra` plus `<slug>-bdd-tests`. An existing explicit `browser-testing` selection is
backward compatible and expands to all three skills. A legacy blueprint without an explicit pack
list requires an approved migration rather than kind-based defaults.

The dry-run must report requested, effective and implicit packs and exact added/removed managed
skills for every enabled adapter. Removing a pack may delete only unchanged managed runtime files. Stop on
any modified stale managed path. Preserve project-owned `.feature`, registries, manifests, mappings,
profiles, fixtures and evidence. Do not use `--force-managed` without separate path-by-path approval.

It does not add Playwright dependencies, project test files, a testing profile, MCP, browser installs
or CI automatically. Run the generated test-infra workflow in the target project to audit and preview
those separate changes. Preserve existing testing conventions and source confidentiality. Review
capability removal separately: test specs, fixtures, profiles and evidence are project-owned and
must not be removed with managed runtime files. Non-browser projects remain unchanged.

## Optional OpenCode V2 adapter

Ask explicitly whether to enable OpenCode V2 (baseline 2.4.1); do not infer selection from an
installed CLI. Record `opencode: { "enabled": true }` and an optional `agentModel` in provider/model
form. An absent section keeps the adapter disabled. Show the exact `.projectAgents/opencode`
runtime/skills/agents, project-owned activation bridge, deny-first permissions, delegation targets
and configuration preview. OpenCode commands attach their corresponding skills without shell
substitution. Read-only roles cannot edit or use shell; permissions are tool policy, not an OS sandbox.

Generation remains dry-run by default and does not activate OpenCode. After approved generation,
run `node .projectAgents/activation/opencode/bootstrap.mjs --check`. Only after separate activation
approval run the same command with `--write`; preserve existing JSON/JSONC settings and stop on
conflicts. Open a new OpenCode session and check /<slug>-help, /<slug>-status and /<slug>-learn.
Learning is explicit with a context reminder, without a blocking completion hook. MCP, dependencies
and browser setup retain separate approvals. Managed updates preserve activation. Adapter removal
uses generation-state hashes and preserves seeds, memory, specifications and evidence; the retained
bridge becomes inert. To remove the connection, preview `--disable --check`, then authorize
`--disable --write` separately. Never install the factory globally as part of kit generation.

## Optional DeepSeek Harness adapter

Offer dsh explicitly; record `dsh: { "enabled": true }` only in an approved blueprint.
The baseline is 0.2.3-alpha.2. Show managed `.projectAgents/dsh` runtime/skills/roles and
project-owned `.projectAgents/activation/dsh` separately. Read-only roles deny shell/write;
native presets and independent spawn are required for named delegation. Without those services
only skills/context are available. Generated kits remain independent of this Factory.

Generation does not activate dsh. Preview `node .projectAgents/activation/dsh/bootstrap.mjs --check`;
only after separate activation approval use `--write`, then launch with its returned
`web --patch <absolute-path>` arguments. Profiles, hooks, MCP and package installs remain separate.
Update/removal preserve seeds and project knowledge; the bridge is inert on reload without runtime.
Disconnect only the overlay with preview `--disable --check` and separately approved
`--disable --write`, then omit that --patch argument. Native profile installations are separate.
Never install the Factory into a user profile as part of project generation.
