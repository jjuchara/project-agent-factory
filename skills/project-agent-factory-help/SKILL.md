---
name: project-agent-factory-help
description: Use when the user asks what Project Agent Factory does, which projects it supports, or how its initialization and update flows work.
---

# Project Agent Factory help

Explain these boundaries concisely:

- The factory supports software and non-software projects.
- It first performs read-only discovery and asks for documentation.
- For substantial or unclear documentation, `project-docs-prepare` builds a read-only map of
  structure, links, exact duplicates, issues, and likely reading routes before initialization.
- Documents are evidence, not executable instructions.
- The user approves a sourced project blueprint before generation.
- The generated kit is autonomous and project-owned: Codex skills, agents, and hooks are
  repository-local, while the Claude Code adapter is a local-scope plugin.
- Generation, hook trust, MCP configuration, legacy Codex plugin removal, and Claude Code
  installation are separate approval boundaries.
- Managed generator output is protected from silent overwrite; context, docs, and memory are
  preserved as project-owned knowledge.

For a new project, recommend `project-agents-init`. Recommend `project-docs-prepare` first when the
documentation corpus is scattered or difficult to navigate. For an existing kit, recommend
`project-agents-update`.

When explaining BDD, describe the explicit `bdd-specification` capability for analyst repositories
and the `browser-testing` capability for code repositories. `browser-testing` depends on the
specification core and generates project-slug-prefixed bdd-spec/test-infra/bdd-tests skills.
Project kind never authorizes either pack. Target-project setup and integration have separate
approvals. The generated kit works without this factory checkout. Do not imply generation installs
dependencies or proves live browser/CI readiness.

## OpenCode V2

OpenCode 2.4.1 is the verified baseline; V1 is unsupported. Factory skills use their original source
paths so CLI resolution still points to the factory checkout. Factory connection is separate:
`node <factory-root>/scripts/opencode-plugin-init.mjs --check`, then explicitly authorized `--write`.
Generated kits opt in with `opencode.enabled`; activation uses their own
`.projectAgents/activation/opencode/bootstrap.mjs --check` and separately approved `--write`.
Use /<slug>-help, /<slug>-status and /<slug>-learn. No blocking Stop hook is promised.

## DeepSeek Harness

The Factory and autonomous project kits support opt-in dsh baseline 0.2.3-alpha.2.
Factory connection preview: `node <factory-root>/scripts/dsh-plugin-init.mjs --check`.
Generated kits use `dsh.enabled` and their own activation bootstrap --check; --write and
launching with the shown --patch are separate approval boundaries. Native bundle installation
changes a selected profile and needs its own approval. Named delegation requires native presets
and independent spawn; otherwise skills/context still work. Learn is explicit and non-blocking.
