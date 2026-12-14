# HeLm command and compatibility contract

The public executable for the successor release is `helm-project`. Check
`PATH` for a collision before installation. The Kubernetes Helm command uses
its own executable name. Each logical operation ID resolves to one implementation,
with CLI and native/MCP bindings that enforce the same scope and effects.

## Factory entry points

| Current PAF skill | HeLm chat command | HeLm CLI route |
| --- | --- | --- |
| `project-agent-factory-help` | `helm-project-help` | `helm-project help` |
| `project-agents-init` | `helm-project-init` | `helm-project project init` |
| `project-agents-update` | `helm-project-update` | `helm-project project update` |
| `project-docs-prepare` | `helm-project-docs-prepare` | `helm-project project inspect-docs` for the deterministic inventory |

The chat flows retain calls for evidence, analysis, and user decisions. The
CLI uses supplied inputs and application approvals. Existing direct commands
remain available in the legacy checkout.

| PAF Factory CLI operation | Proposed binding under `helm-project` |
| --- | --- |
| `inspect` | `project inspect` |
| `inspect-docs` | `project inspect-docs` |
| `generate` dry run / `generate --write` | `project generate plan` / `project generate apply` |
| `validate-kit` | `project validate` |
| `validate-factory` | `diagnostics validate-factory` |

## Generated project commands

The installer confirms a lower-case kebab-case slug. Migration proposes the
existing slug and preserves the stable project ID. The approved migration
moves the kit from `.projectAgents` to `<slug>-helm`.

Keep the existing public names and logical workflow IDs. The entry point remains
`<slug>`. Core suffixes remain `help`, `plan`, `verify`, `review`, `learn`,
`status`, `memory`, and `self-learning`. Pack-specific suffixes remain
`research`, `analyze`, `synthesize`, `document`, `debug`, `simplify`,
`bdd-spec`, `test-infra`, and `bdd-tests`. Add `<slug>-handoff` and
`<slug>-delegate` when the required capabilities are available.

Each session exposes the global HeLm catalogue and commands for its bound project.
Check the resolved workspace before each operation. Report command and path
collisions in the installation preview and require resolution before applying.
This also covers a legacy slug whose expanded command matches a new global name.

## Deterministic BDD bindings

Keep the three chat workflow names and their existing project scope. Review and
approval stay in the workflow. The service handles deterministic operations.

| Legacy CLI operation | Logical operation ID | CLI subcommand after `helm-project test` |
| --- | --- | --- |
| `check-bdd` | `test.specification.check` | `specification check` |
| `inspect-bdd` | `test.specification.inspect` | `specification inspect` |
| `validate-data` | `test.data.validate` | `data validate` |
| `validate-gitlab-ref` | `test.bundle.validate-source` | `bundle validate-source` |
| `prepare-bundle` | `test.bundle.prepare` | `bundle prepare` |
| `validate-bundle` | `test.bundle.validate` | `bundle validate` |
| `audit-infra` | `test.infrastructure.audit` | `infrastructure audit` |
| `plan-infra` | `test.infrastructure.plan` | `infrastructure plan` |
| `apply-infra` | `test.infrastructure.apply` | `infrastructure apply` |
| `import-results` | `test.results.import` | `results import` |
| `check-coverage` | `test.coverage.check` | `coverage check` |
| `schemas` | `test.schemas.list` | `schemas list` |

Enable `bddSpecification` for the first six routes. Enable `bddExecution` for
all twelve, including execution schemas on the shared data validation route. Read operations
accept a scoped protocol request with `input.args` containing the CLI flags and
values. A write requires `--write` on `bundle prepare` or `infrastructure apply`.
The generated execution CLI accepts every row under both spellings.
The generated analyst CLI accepts both the legacy column and `test` followed by
the last column. See [examples](browser-testing.md#execution-cli).

Keep the legacy CLI entry point adapters until migration proves their expected
inputs, outputs, and effects, including operations shared by the specification
and execution CLIs.

## Compatibility period

Keep transition aliases through HeLm 1.x. Resolve each old name into the same
scoped operation and ensure one active provider registration per route. Preserve
legacy registrations when required by an active session. Consider removing
aliases in 2.0 after verifying consumer migration and announcing the change.
The legacy PAF tag remains available independently.

## Stage 1 CLI routes

| Operation ID | `helm-project` route | Native descriptor | Scope |
| --- | --- | --- | --- |
| `core.help` | `help` | `helm_help` | Global |
| `project.status` | `project status` | `helm_project_status` | Bound project and workspace |

The runtime catalogue supplies both route sets. Help lists commands available
from the current cwd and caller's authority. `request` reads a v1 JSON
envelope from stdin. Provider registration and the other routes listed above
are part of later stages. See [the core contract](helm-core-contract.md).

## Stage 2 context and discovery routes

| Operation ID | Route | Native descriptor |
| --- | --- | --- |
| `agents.discover` | `helm-project agents discover` or JSON request | `helm_agents_discover` |
| `context.export` | JSON request | `helm_context_export` |
| `context.validate` | JSON request | `helm_context_validate` |

The CLI exposes project-scoped read operations. The managed host owns live
registration and delivery. See the [Discovery and Context contract](helm-context.md).

## Stage 3 managed job routes

A trusted managing host may expose the project-scoped `jobs.submit`,
`jobs.status`, `jobs.cancel` and `jobs.recover` native operations. Their
descriptors use the `helm_jobs_` prefix. Job submission needs spawn and
delivery authority plus access to the selected profile. The project CLI
continues to expose read-only operations. Provider and profile availability
are described in the [managed execution contract](helm-execution.md).

## Stage 4 installer preview routes

| Operation ID | Route | Native descriptor |
| --- | --- | --- |
| `installer.migration-plan` | `helm-project project migrate plan` or global JSON request with empty input | `helm_installer_migration_plan` |
| `installer.preflight` | `helm-project project install preflight` or JSON request | `helm_installer_preflight` |
| `installer.analysis-preview` | JSON request | `helm_installer_analysis_preview` |
| `installer.preview` | JSON request | `helm_installer_preview` |
| `installer.plan` | JSON request | `helm_installer_plan` |
| `installer.apply` | Explicit local `helm-project project install apply` with approved input on stdin | Local CLI only |

The installer runs from the target directory and supports a project without
a binding. The [installer contract](helm-installer.md) specifies their
inputs and the separate approval boundary for file writes and activation.

| Operation ID | Route | Native descriptor |
| --- | --- | --- |
| `installer.activation-plan-<provider>` | `helm-project project install activation-plan <provider>` or project-scoped JSON request | `helm_installer_activation_plan_<provider>` |
| `installer.activate-<provider>` | Explicit local `helm-project project install activate <provider>` with approved digest on stdin | Local CLI only |

Provider IDs are `codex`, `claude`, `opencode` and `dsh`.

## Pinned project updates

| Operation | CLI | Native route |
| --- | --- | --- |
| `installer.update-check`, `installer.update-plan`, `installer.update-verify` | `helm-project project update <check\|plan\|verify>` | `helm_update_<action>` on the pinned runtime |
| `installer.update-apply`, `installer.update-rollback`, `installer.update-recover` | `helm-project project update <apply\|rollback\|recover>` with an approved digest on stdin | Local CLI only |

See the [installer contract](helm-installer.md#update-a-pinned-installation)
for the launcher required by each action.

## Migration writes

The explicit local CLI commands `helm-project project migrate apply` and
`helm-project project migrate rollback` accept the approved digest on stdin
as described in the [migration procedure](helm-legacy-migration.md#apply-and-reverse-a-migration).
The global operations `installer.migration-apply` and
`installer.migration-rollback` have no native write route.

## Workspace adapter removal

`installer.removal-plan-<provider>` is a project read available as
`helm-project project install removal-plan <provider>` or
`helm_installer_removal_plan_<provider>`. The project write
`installer.deactivate-<provider>` requires the explicit
[local deactivation command](helm-installer.md#deactivate-a-workspace-adapter).
