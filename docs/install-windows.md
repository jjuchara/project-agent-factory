# Install HeLm on Windows

[Verify and unpack the release archive](helm-release.md) before continuing.

Use PowerShell 7 and the verified Windows bundle for the host architecture.
Windows 10 and Windows 11 share this entry point. Keep the unpacked bundle
at its selected location and use a filesystem that supports hard links.

Development verification uses Windows on ARM64. Windows 10 22H2 x86-64
is required before uploading the release candidate. Windows 11 25H2 x86-64
is optional for that upload and scheduled for testing on the uploaded
candidate as part of [HeLm 1.0 release acceptance](helm-release-acceptance.md).

```powershell
$installer = Join-Path $Bundle 'install-windows.ps1'
& $installer -BundleDirectory $Bundle -ProjectDirectory $Project
& $installer -BundleDirectory $Bundle -ProjectDirectory $Project -InputFile ./plan-request.json request
& $installer -BundleDirectory $Bundle -ProjectDirectory $Project -InputFile ./approved-apply.json project install apply
& $installer -BundleDirectory $Bundle -ProjectDirectory $Project -InputFile ./approved-activation.json project install activate dsh
```

Use UTF-8 input files. The script resolves literal paths and invokes the
native launcher with distinct arguments. Run the same approved apply after
an interruption. Run `project status` afresh and record the Windows build,
PowerShell version, installer receipt and provider qualification. The
[installer contract](helm-installer.md) defines the approval and request formats.
