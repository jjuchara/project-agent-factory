# HeLm legacy inventory and migration

Inspect the installed Factory separately from each generated project kit. Capture
the Factory version and installation source, provider registrations, cache
identity, and project-local activation. Presence of a marketplace or activation
file establishes an artifact; runtime diagnostics establish active registration.

For each generated kit, inventory the project slug, profile and generation-state
schema versions, installed workflow IDs, adapter artifacts, Git worktrees and
HEADs, and the ownership and digests of generated paths. Check paths against the
canonical workspace root before reading or hashing them. Report modified or missing
managed files and retain unknown ownership as an open item. Include AGENTS.md
blocks and project-owned context, memory, rules, testing evidence, and links in
the migration plan. Keep credentials and private contents out of inventory output.

The migration qualification set includes a base kit, an analyst-only BDD kit, a
full browser-testing kit, and one logical project with several worktrees. Include
repository-local Codex assets, Claude marketplace and registration, and the
optional OpenCode and DSH bridges. Account for kits with customized project-local
registration or missing standard entry points. Exercise ownership conflicts in
disposable copies before approving a live pilot.
