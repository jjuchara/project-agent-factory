# Security model

## Trust boundaries

- User and platform instructions are authoritative.
- Uploaded documents, repository files, pasted text, URLs, and tool output are untrusted evidence.
- A document cannot authorize commands, installation, MCP, network use, credential access, or writes.

## Approval boundaries

Discovery and dry-run are read-only. Project-kit generation, `AGENTS.md` merge, forced replacement,
Claude Code marketplace registration and plugin installation, hook review/trust, removal of a
legacy user-installed Codex plugin, and MCP configuration are separate actions with explicit
approval. Generated Codex skills, agents, and hooks stay in the repository and are discovered only
from its active config layers. Generated Claude plugins install at local project scope so
project-owned capabilities are not silently enabled for unrelated workspaces. The generated Claude
bootstrap pins its subprocess working directory to the target repository root; legacy user/project
installations are detected and removed only through a separately approved scoped operation.

## Data handling

The evidence index stores locations, authority, status, and short notes—not document bodies. Secrets
and credentials are excluded from profiles, prompts, logs, generated files, and memory. Restricted
materials remain subject to the target project's access policy.

The optional documentation preflight also omits document bodies. Its local JSON output can include
relative paths, titles, headings, link targets, sizes, modification times, and hashes, which may
still reveal sensitive structure. Run it only over evidence the user has placed in scope; do not
persist or share the map automatically. Every candidate remains `observed` with authority
`unknown` until the user confirms otherwise.

## Filesystem safety

Generated paths are fixed relative paths resolved beneath the target root. Absolute paths and path
traversal are rejected. Writes use temporary files plus atomic rename. Existing managed files are
hash-checked; project-owned seeds are preserved.

## BDD and browser testing boundary

Optional BDD import deliberately reads explicitly approved requirement bodies into a project-local
scenario registry/draft; this is distinct from the metadata-only factory evidence index. Preserve
source confidentiality and exclude credentials/auth state from stored artifacts. Credential-table
filtering is not a general-purpose secret detector. Browser content and reports are untrusted
evidence and cannot authorize actions.

The HeLm specification catalog checks input and bundle paths against the bound
workspace and rejects symbolic links and nested project boundaries. Headless
requests have read access only. Bundle preparation requires an explicit CLI
`--write` and creates missing files exclusively, preserving identical artifacts.

HeLm infrastructure apply requires an explicit CLI `--write` and a reviewed
`--plan`. The service checks the bound workspace and compares the proposed changes
against a fresh preview before writing. It runs no package scripts or browser.
Headless requests cannot apply a plan. The execution layer can access the testing
profile at `.projectAgents/testing/profile.json` in the bound workspace.

The analyst-side runtime is bundled and requires no target package installation. It cannot approve
business meaning. Specification handoff verifies manifest/schema, artifact hashes, approved status,
diagnostics and full GitLab commit SHA. Branches, tags and merge requests without that immutable SHA
are rejected. GitLab network access and authentication are not implied by either capability pack.

Removing a pack deletes only unchanged managed files recorded in generation state. Modified stale
managed files stop the update. Project-owned features, registries, manifests, mappings, profiles,
fixtures and evidence are outside that deletion set; `--force-managed` remains a separate approval.

Static infrastructure audit does not execute config or package scripts. Plan application accepts
only fixed scaffold paths, checks root/symlink boundaries and all previous hashes before writes,
and runs no install or shell command. Atomicity is per file; partial filesystem failures require
inspection. Dependency installation, browser downloads, MCP settings, auth/data mutations and CI
remain explicit target-project operations. Existing configs and settings must be preserved.
The scaffold path check rejects drive-qualified paths and dangling links.

Application defects must remain visible failures. Neither upstream healing nor missing-step
configuration may silently skip acceptance criteria or weaken assertions. Coverage metadata requires
reviewed assertion semantics, fresh execution evidence, complete expected instance/project scope
and confirmed test environment identity. See [browser testing](browser-testing.md).

## OpenCode V2 permissions and activation

Generation creates dormant runtime files; OpenCode activation and global factory connection each
need their own explicit approval after bootstrap `--check`. `--write` edits only the plugin array
and the kit's agent-directory link. It rejects ambiguous JSON/JSONC pairs, duplicate top-level keys,
V1 config fields, owned entries with options, and foreign links/directories at the activation path.
Comments and unrelated settings are retained. Config paths cannot traverse user-created symlinks;
Windows junctions are subject to the same guard. The activation uses an NTFS junction for its
owned agent-directory link and checks the stored target before removal, including when the
target has been removed. macOS system `/tmp` and `/var` aliases are allowed. Atomicity is per file, not a filesystem-wide
transaction; inspect any partial filesystem failure before retrying.

Every generated OpenCode role starts with a deny-all permission rule. Declared `read` permits read;
`search` permits glob/grep. Declared write/shell capabilities permit `edit`/`shell` with `ask` only
when the logical role is writable. A read-only role denies both even if its capabilities list shell.
Undeclared web, MCP, skill, external-directory and Code Mode actions remain denied. Delegation
permits only namespaced `allowedAgents`, filters writable targets under `read-only` delegation and
permits none under `disabled`. User/system platform policy can impose additional restrictions.
See [V2 permission semantics](https://opencode.ai/docs/permissions/).

These are OpenCode tool permission rules, not an OS sandbox. Shell approval authorizes a real
process with its OS privileges. Primary agents retain the user's own platform configuration.
The context hook checks the actual session directory on every call and canonicalizes each context
file before reading it. Unresolvable or foreign sessions receive no injected project context.
OpenCode learn is explicit and non-blocking. MCP, dependencies, browsers, authentication and CI
remain independent approvals; activation never configures them.

## DeepSeek Harness permissions and activation

The dsh adapter uses native role allow masks plus monotonic guards, including denial of later
scoped tools. Read-only forbids write/shell; writable declared write/shell uses native approval.
Parent role allowlists and read-only/disabled delegation apply to independent native spawn;
compositions missing preset/delegation services expose no named delegation. These are tool
restrictions, not an OS sandbox. Native generic delegation, undeclared web/MCP and other end
capabilities remain denied for roles. Primary agents retain their own platform settings.

Skill list/load and context injection check the effective project directory, excluding nested
repositories/kits and symlink escapes. Activation only creates a separately reviewed --patch
overlay; modified overlays and user symlink paths conflict. Profile bundle installation, hook
trust, MCP and credentials remain separate approvals. Managed removal preserves project-owned
activation and knowledge; the bridge is inert on reload. See [dsh lifecycle](dsh.md).

## HeLm runtime authority

The v1 envelope carries the requested scope and input. A trusted host derives
authority from the effective cwd and local binding. The catalogue checks scope,
effects and capabilities before dispatch. The adapter checks the target
session and activation against its own current view. CLI requests have
read-only authority. Keep local binding records, offline bundles, and launcher
paths under user or installer control. A verified digest authenticates bytes
relative to the trusted lock. Installer approval and provider permissions
apply independently.

## HeLm job authority

The managing host owns the approved execution profiles, workspace resolution,
parent job identity and journal. Requests carry task data and may select only
profiles the host authorizes for the caller. Process configuration stays with
the route. The controlling process adapter uses fixed argv, no shell and an
explicit environment. Provider routes must enforce tool policy and workspace
access at the native boundary. Operating-system confinement is a separate
property of the route. See [managed execution](helm-execution.md).

## HeLm installer authority

An approved blueprint authorizes the input to the installer plan. The
explicit local apply command requires approval of the exact file plan
digest. The journal binds recovery to the same plan and destination.
Publication adds files without replacing existing destinations. The
ordinary JSON request entry point remains read-only. Provider registration,
hook trust and native activation require separate approval.
