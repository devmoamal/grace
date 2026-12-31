#requires -Version 7.0
# Builds the native Grace desktop agent for this Windows machine into desktop\dist\.
#
# Run this ON Windows in PowerShell 7: Blood's Windows target needs the Windows SDK,
# MSVC C++ Build Tools, Clang 16+ and lld-link (see the Blood installation notes).
# It cannot be cross-built from Linux.
$ErrorActionPreference = "Stop"

Set-Location (Join-Path $PSScriptRoot "..")

if (-not $IsWindows) {
    Write-Error "build-windows.ps1 must run on Windows; build the Windows binary on a Windows machine"
    exit 1
}

$archRaw = $env:PROCESSOR_ARCHITECTURE
switch ($archRaw) {
    "AMD64" { $arch = "x64" }
    "ARM64" { $arch = "arm64" }
    default {
        Write-Error "build-windows.ps1: unsupported architecture '$archRaw' (expected AMD64 or ARM64)"
        exit 1
    }
}

if (-not (Get-Command blood -ErrorAction SilentlyContinue)) {
    Write-Error "build-windows.ps1: 'blood' was not found in PATH (install the Blood toolchain first)"
    exit 1
}

if (-not (Test-Path "platform\windows.c")) {
    Write-Error "build-windows.ps1: missing platform\windows.c"
    exit 1
}

New-Item -ItemType Directory -Force -Path "dist" | Out-Null
$out = "dist\grace-agent-windows-$arch.exe"

& blood build agent.main --release -o $out
if ($LASTEXITCODE -ne 0) {
    Write-Error "build-windows.ps1: 'blood build' failed with exit code $LASTEXITCODE"
    exit $LASTEXITCODE
}

Write-Host "built $out ($archRaw)"
