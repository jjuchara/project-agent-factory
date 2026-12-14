# HeLm artifact storage

The project anchor owns the local artifact root at `.helm-project/artifacts`.
Linked worktrees inherit the root and section from the machine-local binding.
An explicitly selected external directory must already exist. Call
`describeArtifactDirectory` during preview and record its canonical absolute
path, device and inode in `artifactStorage.external` when applying the approved
binding. A move, replacement, or filesystem identity change requires a new
preview and binding. Existing bindings default to local storage.

The optional `artifactStorage.section` is a kebab-case name of up to 48
characters and defaults to `default`. The workspace write scope is

```text
<root>/project-<SHA-256 of projectId>/section-<section>/workspace-<workspaceId>/
```

With a trusted binding, `previewArtifactStorage` reports the root, project
prefix, workspace write scope and availability without creating directories.
`helm-project project status` includes the same report. Availability is a
read-only inspection of the path and configured directory identity. Filesystem
permissions and support for hard links are exercised when publishing.

`publishArtifact` accepts a trusted workspace binding, the `jobs` or `context`
record kind, a stable record ID, and the serialized JSON bytes. Callers authorize
the workspace and record before invoking it. The function hashes the ID to
form the filename, writes and syncs a temporary sibling, and publishes it
using a hard link. A retry of the same ID with identical bytes returns
`existing`. A different record at the same path yields a collision. Separate
workspaces and record kinds are independent. If the external directory goes
offline, restore it and retry with the same ID. The write fails while it is
unavailable and the configured destination stays selected.

The approved directory and its descendants require a trusted filesystem and
OS permissions that prevent untrusted writers from moving or replacing path
components during publication. Symbolic links in the generated paths are
rejected. Use a filesystem that supports hard links for publication.
A terminated writer can leave a hidden `.pending-*` file which an operator can
remove after confirming that the writer has exited. The execution and delivery
journals still belong to their managing host. Git commits, synchronization and
publication are separate actions requiring approval.
