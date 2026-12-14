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

Qualify the Claude-specific migration steps under the HeLm documentation
track, using local fixtures where applicable. See the [release acceptance
contract](helm-release-acceptance.md).

## PAF 0.1.0 baseline

The legacy maintenance branch is `release/paf-legacy`. The annotated tag
`paf-v0.1.0` resolves to `d33b1327f1b96fb70c213be35d97de94848c55bc`. Keep that
tag immutable and retain it throughout the migration.

Use a clean checkout of the tag from a repository that contains the refs.
Set `repository` to the local Factory checkout until the refs are published.

```bash
git clone --single-branch --branch paf-v0.1.0 "$repository" paf-legacy
cd paf-legacy
git rev-parse HEAD
npm ci
npm test
npm run validate
npm run validate:claude
```

Use the official Codex plugin validator for the checked-out source. A clean
local clone passed all 61 tests, the Factory and platform validators, and a
read-only inspection of a disposable project. For host installation and
recovery, follow the platform instructions in the tagged checkout using the
same tag. Keep activation scoped and approved. Verify published-tag download
and live installation during release acceptance.
