#Requires -Version 7.0
param(
    [Parameter(Mandatory)][string]$BundleDirectory,
    [Parameter(Mandatory)][string]$ProjectDirectory,
    [string]$InputFile,
    [Parameter(ValueFromRemainingArguments)][string[]]$LauncherArguments
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) {
    throw 'Use this installer on Windows.'
}

$bundle = Get-Item -LiteralPath $BundleDirectory
$project = Get-Item -LiteralPath $ProjectDirectory
if (-not $bundle.PSIsContainer -or -not $project.PSIsContainer) {
    throw 'BundleDirectory and ProjectDirectory must be directories.'
}
$launcher = Join-Path $bundle.FullName 'helm-project.exe'
if (-not $LauncherArguments) {
    $LauncherArguments = @('project', 'install', 'preflight')
}

$inputText = if ($InputFile) { Get-Content -LiteralPath $InputFile -Raw -Encoding utf8 }
Push-Location -LiteralPath $project.FullName
try {
    if ($InputFile) {
        $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        $inputText | & $launcher @LauncherArguments
    } else {
        & $launcher @LauncherArguments
    }
    $status = $LASTEXITCODE
} finally {
    Pop-Location
}
exit $status
