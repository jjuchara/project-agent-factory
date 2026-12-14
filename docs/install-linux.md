# Install HeLm on Linux and Unix

[Verify and unpack the release archive](helm-release.md) before continuing.

Use the verified bundle built for the target operating system and CPU.
Development verification uses Ubuntu 24.04 on ARM64. Ubuntu 24.04 x86_64
is the required Linux target for [HeLm 1.0 release acceptance](helm-release-acceptance.md).
The entry point also recognizes FreeBSD bundles. Qualify additional targets separately.

```sh
"$BUNDLE/install-linux.sh" "$BUNDLE" "$PROJECT"
"$BUNDLE/install-linux.sh" "$BUNDLE" "$PROJECT" request < plan-request.json
"$BUNDLE/install-linux.sh" "$BUNDLE" "$PROJECT" project install apply < approved-apply.json
"$BUNDLE/install-linux.sh" "$BUNDLE" "$PROJECT" project install activate opencode < approved-activation.json
```

Use a filesystem that supports hard links for package and project files.
Keep the verified bundle at its selected location. Repeat the same approved
apply after an interrupted process and run `project status` in the target
worktree. Reuse the [installer contract](helm-installer.md) for request
formats and provider approvals.
