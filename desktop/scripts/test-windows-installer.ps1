#requires -Version 7.0
# Silently installs the built Windows installer, runs the installed agent, then uninstalls it.
param(
    [string]$Setup = ""
)

$ErrorActionPreference = "Stop"
if (-not $Setup) { $Setup = Join-Path $PSScriptRoot "..\dist\grace-agent-windows-x64-setup.exe" }
if (-not (Test-Path $Setup)) { throw "test-windows-installer.ps1: missing installer '$Setup'" }

$installDir = Join-Path $env:RUNNER_TEMP ("GraceAgentTest-" + [guid]::NewGuid().ToString("N"))
try {
    $p = Start-Process -FilePath $Setup -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/DIR=$installDir" -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "installer exited with code $($p.ExitCode)" }

    $agent = Join-Path $installDir "grace-agent.exe"
    if (-not (Test-Path $agent)) { throw "installed agent missing at $agent" }
    & $agent --version
    if ($LASTEXITCODE -ne 0) { throw "installed agent --version failed with code $LASTEXITCODE" }

    $unins = Join-Path $installDir "unins000.exe"
    if (Test-Path $unins) {
        $u = Start-Process -FilePath $unins -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART" -Wait -PassThru
        if ($u.ExitCode -ne 0) { throw "uninstaller exited with code $($u.ExitCode)" }
    }
    Write-Host "Windows installer test passed"
} finally {
    Remove-Item -Recurse -Force $installDir -ErrorAction SilentlyContinue
}
