# Install HeLm on macOS

[Verify and unpack the release archive](helm-release.md) before continuing.

Use the verified macOS bundle for the host architecture and a Terminal or
Herdr shell. Keep the unpacked bundle at its selected location while any
project uses it. The launcher checks its manifest and artifacts before
running the bundled runtime.

```sh
"$BUNDLE/install-macos.sh" "$BUNDLE" "$PROJECT"
"$BUNDLE/install-macos.sh" "$BUNDLE" "$PROJECT" request < plan-request.json
"$BUNDLE/install-macos.sh" "$BUNDLE" "$PROJECT" project install apply < approved-apply.json
"$BUNDLE/install-macos.sh" "$BUNDLE" "$PROJECT" project install activation-plan codex
"$BUNDLE/install-macos.sh" "$BUNDLE" "$PROJECT" project install activate codex < approved-activation.json
```

The first command reports preflight. Prepare the analysis and the approved
JSON requests using the [installer contract](helm-installer.md). Repeat the
same approved apply to recover an interrupted installation. Run
`project status` in the same project and a linked worktree to verify scope.
Record provider and host acceptance separately.
