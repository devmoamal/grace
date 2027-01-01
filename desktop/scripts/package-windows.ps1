#requires -Version 7.0
# Builds the Windows installer (Inno Setup) from the compiled x64 agent.
# Run on Windows:  pwsh -File scripts/package-windows.ps1 -Version 1.0.0
param(
    [string]$Version = "1.0.0",
    [string]$SourceExe = "",
    [string]$OutputDir = ""
)

$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

if (-not $SourceExe) { $SourceExe = Join-Path (Get-Location) "dist\grace-agent-windows-x64.exe" }
if (-not $OutputDir) { $OutputDir = Join-Path (Get-Location) "dist" }

if (-not (Test-Path $SourceExe)) { throw "package-windows.ps1: missing binary '$SourceExe' (build it first)" }
if ($Version -notmatch '^\d+\.\d+\.\d+') { $Version = "1.0.0" }

$iscc = $null
$cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue | Select-Object -First 1
if ($cmd) { $iscc = $cmd.Source }
if (-not $iscc) {
    foreach ($p in @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe")) {
        if (Test-Path $p) { $iscc = $p; break }
    }
}
if (-not $iscc) { throw "package-windows.ps1: Inno Setup (ISCC.exe) not found; install Inno Setup 6" }

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$iss = Join-Path (Get-Location) "installers\windows\grace-agent.iss"

Write-Host "building Windows installer (version $Version)"
& $iscc "/DMyAppVersion=$Version" "/DSourceExe=$SourceExe" "/O$OutputDir" "/Fgrace-agent-windows-x64-setup" $iss
if ($LASTEXITCODE -ne 0) { throw "package-windows.ps1: ISCC failed with exit code $LASTEXITCODE" }

$setup = Join-Path $OutputDir "grace-agent-windows-x64-setup.exe"
if (-not (Test-Path $setup)) { throw "package-windows.ps1: installer missing: $setup" }
Write-Host "built Windows installer: $setup"
Get-Item $setup | Format-List Length, FullName
