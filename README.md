# Project Agent Factory

Project Agent Factory is a project-agnostic meta-plugin for Codex, Claude Code, OpenCode V2 and DeepSeek Harness. It interviews a
user, inspects a repository or document workspace, analyses user-approved evidence, and generates
autonomous platform adapters owned by that project.

It is not limited to software. Generated kits can support analysts, researchers, document-heavy
teams, legal work, audits, product work, operations, or mixed projects.

## Product boundary

The factory and its output are separate products:

```text
project-agent-factory            generated project kit
  interview and inspection        .projectAgents/context
  evidence/profile blueprint      .projectAgents/docs and memory
  schemas and safety checks        project-specific agents and workflows
  deterministic generator         Codex, Claude Code, opt-in OpenCode V2 and DeepSeek Harness adapters
```

The generated kit has no runtime dependency on this factory. Running the factory again is an
explicit migration/update operation.

## Usage

To install or migrate generated capabilities in one specific repository, follow the Russian
[project-local installation guide](Install.md). It includes copy-paste commands for Windows
PowerShell, Linux, and macOS, plus a ready-to-use prompt for migrating legacy project kits.

For a first-time local installation from a downloaded GitHub checkout, follow the Russian guide
[Установка Project Agent Factory из GitHub](docs/installation.md). Immediately after its
requirements, the guide includes two copy-paste AI-assisted prompts: one installs the Factory
globally for the current Codex or Claude Code platform, and the other generates an autonomous
project kit/plugin from the target project. Both preserve explicit approval boundaries for project
files, user configuration, hook trust, and local-scope Claude plugin installation.

Connect the factory in Codex, Claude Code, OpenCode V2 or DeepSeek Harness, open the target project, and invoke
`project-agents-init`. The skill runs a read-only discovery phase, asks for project documentation,
shows a sourced project card and blueprint, and waits for approval before writing anything. One
approved blueprint produces shared project knowledge, a repository-local Codex adapter, a
local-scope Claude Code plugin and, when explicitly selected, OpenCode V2 and dsh adapters.

For a substantial or unclear documentation corpus, invoke `project-docs-prepare` first. It builds a
read-only map of document metadata, Markdown headings, local links, exact-content duplicates,
possible orphans, and likely reading routes. It does not assign source authority or reorganize
files. Any proposed documentation changes remain a separate preview-and-approval operation.

The skill resolves its CLI from the installed skill locator; it does not depend on the target
project's working directory or on a globally exported `PLUGIN_ROOT` variable.

The deterministic CLI used by the skill is:

```bash
node scripts/project-agents.mjs inspect --root /path/to/project
node scripts/project-agents.mjs inspect-docs --root /path/to/project
node scripts/project-agents.mjs generate --root /path/to/project --blueprint /tmp/blueprint.json
node scripts/project-agents.mjs generate --root /path/to/project --blueprint /tmp/blueprint.json --write
node scripts/project-agents.mjs validate-kit --root /path/to/project
```

`inspect-docs` writes nothing and returns JSON conforming to
`assets/documentation-map.schema.json`. Authority remains `unknown` until the user confirms the
source register. `generate` is a dry-run unless `--write` is present. Existing `AGENTS.md` files require the explicit
`--merge-agents` flag. Modified managed files cause a conflict unless the user separately approves
`--force-managed`.

## Development

The [HeLm 1.0 release acceptance contract](docs/helm-release-acceptance.md) defines the required qualification runs for the successor release.

The HeLm stage 1 core provides the scoped JSON CLI and a standalone bundle
builder. See the [core contract and build instructions](docs/helm-core-contract.md). The [installer contract](docs/helm-installer.md)
describes preflight, blueprint approval, resumable installation and
[offline updates with rollback and recovery](docs/helm-installer.md#update-a-pinned-installation).
Use [the migration preview](docs/helm-legacy-migration.md#preview-a-migration)
to inspect legacy kits across worktrees without changing them.
[Apply and rollback](docs/helm-legacy-migration.md#apply-and-reverse-a-migration)
require separate local approval.
Run the bundle smoke with `npm run test:helm:bundle` on a build host with Go.
The [Discovery and Context contract](docs/helm-context.md) covers the scoped
export API, session discovery and managed transport verification.
The [managed execution contract](docs/helm-execution.md) covers the host API
for scoped jobs, queueing and recovery.

Canonical source repository: <https://github.com/jjuchara/project-agent-factory>.

```bash
npm test
npm run build:spec-runtime
npm run validate
npm run validate:claude
python3 /path/to/plugin-creator/scripts/validate_plugin.py .
```

The blueprint and logical catalogs remain vendor-neutral. Optional `codex`, `claude`, `opencode` and `dsh` sections
configure only their respective agent adapters. Codex discovers generated skills, agents, and hooks
from `.agents/` and `.codex/` only while working in that repository; it requires no generated plugin
installation or user-level marketplace registration. Claude Code installation remains a separate
approval boundary and uses local project scope.

Generated public skill names use the project slug: `project-help` becomes `<project-slug>-help`
(for example, `tflex-macros-help`). Codex exposes these commands only inside the owning repository.
Logical workflow IDs in the shared catalog remain unchanged.

## Global PARA project bootstrap

The companion global skill `$create-para-project` creates a documentation-first project environment
from any directory: canonical Russian Obsidian notes, a Git development root under
`/Users/jjuchara/projects`, a repository `AGENTS.md`, and Herdr Plus template/live workspace.

Personal Codex marketplace symlink and installation are conditional and require separate approval;
ordinary projects do not receive plugin-specific setup.

## Optional BDD capabilities

Blueprint schema v2 requires an explicit capability-pack list; project kind never selects packs.
Add `bdd-specification` in an analyst-owned requirements repository to generate autonomous
`<slug>-bdd-spec`, a bundled no-install CLI, registry/diagnostic contracts and immutable GitLab
handoff. Add `browser-testing` in a code repository to include that specification core once and add
`<slug>-test-infra` plus `<slug>-bdd-tests` for Playwright execution and evidence. A previous
explicit `browser-testing` choice remains compatible through dependency expansion.

The [specification CLI](docs/browser-testing.md#specification-cli) accepts both legacy
commands and HeLm routes. New HeLm installations can opt in with `bddSpecification: true`.
For a code repository, `bddExecution: true` includes specification and execution
operations. Infrastructure changes still require a reviewed plan and explicit apply.

Generation does not install target-project dependencies, browsers, MCP or CI. Project-owned
features, bundles, registries, mappings, profiles, fixtures and evidence survive pack removal. See
[the browser testing contract](docs/browser-testing.md).

For development, run `npm ci` before `npm test`; `npm run test:browser` runs the explicit isolated
Chromium/BDD/Test Agents MCP smoke and requires an installed Chromium browser and local process/network permissions.

To watch the smoke in Chromium, run `npm run test:browser:headed` (500 ms between browser
actions), or `npm run test:browser -- --headed --slow-mo 1000` for a custom delay.
`--slow-mo` accepts integer milliseconds from 0 to 2000. The default stays headless with
no delay. Observation options apply to both BDD runs (healthy and intentionally broken)
and the MCP exploration seed in the disposable project; generated kits and user settings
are unchanged. Headed runs require a graphical desktop. This is not an interactive debugger.

Human BDD requirements can be checked with the generated `<slug>-bdd-spec` workflow (`check bdd`): it asks blocking analyst questions before technical conversion and binds explicit approval to the current report and scenario signatures. See [BDD workflow and manual acceptance](docs/browser-testing.md#human-to-technical-conversion-and-manual-acceptance).

## Optional OpenCode V2

OpenCode V2 baseline is **2.4.1**; V1 is unsupported. Enable kit generation explicitly with
`"opencode": { "enabled": true }` in the approved blueprint. An optional `agentModel` uses
`provider/model[#variant]`. Omitting the section preserves the previous artifact set.

To connect the factory itself, preview `node scripts/opencode-plugin-init.mjs --check`, then run
`--write` only after separate installation approval. It registers the native package at `opencode/`
in global OpenCode JSON/JSONC settings and retains original skill source paths for CLI resolution.

Generated runtime, skills and agents live in `.projectAgents/opencode`. Generation does not activate
them. Preview `node .projectAgents/activation/opencode/bootstrap.mjs --check`, authorize the exact
diff separately, then use `--write`. The project-owned bridge survives updates; removal of unchanged
managed runtime leaves it inert. To disconnect, preview `--disable --check`, then authorize
`--disable --write`. Conflicting configuration or agent links stop bootstrap.

Open a fresh OpenCode session and invoke `/<slug>-help`, `/<slug>-status` and `/<slug>-learn`.
Commands attach skills without shell substitution. Native agents use `<slug>/<logical-agent-id>`.
The context hook resolves each session's project and loads rules and the memory index. Learning is
explicit with a context reminder; OpenCode has no blocking completion hook in this version.
Agent permissions deny undeclared actions; read-only roles cannot edit or use shell. Writable roles
with shell capability ask before shell use. These rules are tool policy, not an OS sandbox.

`npm run test:opencode` runs an isolated native discovery smoke using installed OpenCode 2.4.1,
temporary XDG directories and a loopback server. It verifies factory/kit loading, agent discovery,
help/status/learn registration, nested startup and absence of kit commands in a neighboring project.
It makes no model or MCP calls. Conversational workflows and OpenCode MCP remain manual gates.
See [installation](docs/installation.md#opencode-v2) and [architecture](docs/architecture.md#opencode-v2-adapter).

## Optional DeepSeek Harness

Enable `dsh: { "enabled": true }` in an approved blueprint for an autonomous dsh adapter.
Baseline is **0.2.3-alpha.2**, requiring Node `^24.22.3 || >=26.13.1` to run dsh. The Factory
also runs as a native Cordis plugin. Preview its connection with
`node scripts/dsh-plugin-init.mjs --check`; generated kits use
`.projectAgents/activation/dsh/bootstrap.mjs --check`. Activation and profile installation
require separate approval. See [dsh contracts and verification](docs/dsh.md).

For versioned HeLm archives, follow the [candidate verification and recovery guide](docs/helm-release.md).
