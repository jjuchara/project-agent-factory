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

Keep the legacy CLI entry point adapters until migration proves their expected
inputs, outputs, and effects, including operations shared by the specification
and execution CLIs.

## Compatibility period

Keep transition aliases through HeLm 1.x. Resolve each old name into the same
scoped operation and ensure one active provider registration per route. Preserve
legacy registrations when required by an active session. Consider removing
aliases in 2.0 after verifying consumer migration and announcing the change.
The legacy PAF tag remains available independently.
