# Blueprint contract

The approved blueprint is the only input to deterministic generation.

Required sections:

- `project`: identity, kind, purpose, language, artifacts, and capability packs;
- `policies`: communication, write approval, confidentiality, citation, and delegation;
- `qualityCriteria`: observable conditions for completion;
- `sources`: provenance register with authority and confirmation status.

Optional sections provide executable project commands, unresolved questions, and adapter settings.
`codex` can override agent model and reasoning effort; `claude` can override agent model, effort,
and maximum turns. Adapter settings do not change logical agent identity or shared project policy.

Supported project kinds are software, analysis, research, legal, documentation, audit, product,
operations, and mixed. Capability packs—not project kind alone—determine generated specialist roles
and workflows.

Blueprint schema version 2 requires an explicit `project.capabilityPacks` array; an empty array is a
valid choice. Project kind never supplies defaults. Version 1 blueprints remain readable only when
they already contain an explicit pack list. A legacy blueprint without that list must be migrated
through an approved diff.

`bdd-specification` adds the generated project bdd-spec workflow, bundled parser/validator,
registry and specification-manifest contracts. `browser-testing` declaratively depends on it and
adds test-infra/bdd-tests plus execution helpers. Dependency expansion is deterministic and
deduplicated; an existing explicit `browser-testing` choice therefore remains compatible and gains
the specification core once.

The target-project testing profile is created by a separately approved setup workflow, not by the
blueprint generator. No URL, credentials, MCP server or Playwright installation is added to the
shared logical blueprint. Project-owned features, bundles, registries, mappings, profiles, fixtures
and evidence survive capability updates/removal. See [browser testing](browser-testing.md).

## OpenCode V2 selection

`opencode` is optional and disabled when omitted. If present, it requires boolean `enabled` and
accepts optional `agentModel` in `provider/model[#variant]` form. Unknown fields are rejected.
Example: `"opencode": { "enabled": true, "agentModel": "anthropic/claude-sonnet-5-5" }`.
Model availability is checked by OpenCode at execution time, not by deterministic generation.
The baseline is OpenCode 2.4.1; V1 is outside this contract. Existing blueprints create the same
previous artifact set. Init/update explicitly ask for adapter selection and preview files,
deny-first permissions, namespaced delegation and the separate activation step.

Dry-run reports include OpenCode selection, baseline, permission limits and activation guidance;
added/removed managed-skill paths include OpenCode. `validate-kit` reports adapter selection and
checks its required managed artifacts against generation state. `validate-factory` includes the
native factory package. Adding/removing the adapter follows ordinary managed/seed/block ownership.

## DeepSeek Harness

Optional `dsh: { "enabled": true }` enables the dsh adapter, pinned to baseline 0.2.3-alpha.2.
`enabled` must be a boolean; no additional dsh fields are accepted. An absent/disabled section
adds no dsh artifacts. Model settings inherit from the native parent. Logical capabilities,
delegation and workflow definitions remain shared; activation is separately approved. See [dsh](dsh.md).
