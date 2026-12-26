#requires -Version 5.1
<#
.SYNOPSIS
Installs ChudHUD's GSI config (gamestate_integration_chudhud.cfg) into the
Counter-Strike 2 cfg directory.

.DESCRIPTION
Finds the CS2 cfg directory through the Steam registry entries and every Steam
library listed in steamapps\libraryfolders.vdf, then copies
gamestate_integration_chudhud.cfg into
<library>\steamapps\common\Counter-Strike Global Offensive\game\csgo\cfg\.

Safety:
  * Target missing            -> copy the config.
  * Target identical          -> nothing to do, exit 0.
  * Target differs            -> refuse (exit 2) unless -Force is given.
  * With -Force               -> back up the old file to
                                 gamestate_integration_chudhud.cfg.bak-<stamp>
                                 and then copy. The backup name does not end in
                                 .cfg, so CS2 will not load it as a GSI config.
  * -WhatIf                   -> print what would happen, change nothing.

CS2 reads GSI configs only at launch, so restart CS2 after installing.

.PARAMETER CfgDir
Explicit CS2 cfg directory (the folder that contains the .cfg files). Skips
Steam detection. Useful for testing against a fake cfg directory.

.PARAMETER SteamDir
Explicit Steam root (the folder that contains steamapps\libraryfolders.vdf).
Skips registry detection; mainly for tests and portable Steam installs.

.PARAMETER SourceCfg
Path to the source gamestate_integration_chudhud.cfg. Defaults to the copy in
the repository root.

.PARAMETER Force
Replace an existing, different gamestate_integration_chudhud.cfg (a backup is
kept).

.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-gsi.ps1

.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-gsi.ps1 -WhatIf

.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-gsi.ps1 -Force

.NOTES
Exit codes: 0 = installed, already up to date, or -WhatIf; 1 = error (source or
cfg directory not found, ambiguous install, copy failed); 2 = existing config
differs and -Force was not given.
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [string]$CfgDir,
    [string]$SteamDir,
    [string]$SourceCfg,
    [switch]$Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# SupportsShouldProcess provides the standard -WhatIf switch. Capture it and
# clear the preference variable for the body so read-only cmdlets (path
# resolution, Get-FileHash) still run under -WhatIf; writes are gated on
# $Simulate explicitly below.
$Simulate = [bool]$WhatIfPreference
$WhatIfPreference = $false

$ConfigName = 'gamestate_integration_chudhud.cfg'
$LegacyName = 'gamestate_integration_myhud.cfg'
$Cs2Relative = 'steamapps\common\Counter-Strike Global Offensive'
$Cs2CfgRelative = 'game\csgo\cfg'

function Write-Note([string]$Message) {
    Write-Host "[chudhud] $Message"
}

function Write-Warn([string]$Message) {
    Write-Host "[chudhud] warning: $Message" -ForegroundColor Yellow
}

function Fail([string]$Message, [int]$Code) {
    [Console]::Error.WriteLine("[chudhud] error: $Message")
    exit $Code
}

function ConvertTo-NormalPath([string]$Value) {
    if (-not $Value) { return $null }
    $normalized = $Value.Trim().Trim('"').Replace('/', '\')
    return $normalized
}

function Add-UniquePath {
    param(
        [System.Collections.Generic.List[string]]$List,
        [string]$Candidate
    )
    if (-not $Candidate) { return }
    $normalized = ConvertTo-NormalPath $Candidate
    if (-not $normalized) { return }
    $seen = $false
    foreach ($existing in $List) {
        if ([string]::Equals($existing, $normalized, [System.StringComparison]::OrdinalIgnoreCase)) {
            $seen = $true
            break
        }
    }
    if (-not $seen) { $List.Add($normalized) }
}

function Get-RegistrySteamRoots {
    $roots = New-Object 'System.Collections.Generic.List[string]'
    $keys = @(
        'HKCU:\Software\Valve\Steam',
        'HKLM:\SOFTWARE\WOW6432Node\Valve\Steam',
        'HKLM:\SOFTWARE\Valve\Steam'
    )
    foreach ($key in $keys) {
        try {
            $item = Get-ItemProperty -LiteralPath $key -ErrorAction Stop
        } catch {
            continue
        }
        foreach ($name in @('SteamPath', 'InstallPath')) {
            $property = $item.PSObject.Properties[$name]
            if ($property -and $property.Value) {
                Add-UniquePath -List $roots -Candidate ([string]$property.Value)
            }
        }
    }
    $x86 = ${env:ProgramFiles(x86)}
    if ($x86) { Add-UniquePath -List $roots -Candidate (Join-Path $x86 'Steam') }
    if ($env:ProgramFiles) { Add-UniquePath -List $roots -Candidate (Join-Path $env:ProgramFiles 'Steam') }

    $existing = New-Object 'System.Collections.Generic.List[string]'
    foreach ($root in $roots) {
        if (Test-Path -LiteralPath $root -PathType Container) {
            $existing.Add((Get-Item -LiteralPath $root).FullName)
        }
    }
    return $existing.ToArray()
}

<#
Reads steamapps\libraryfolders.vdf and returns every existing library folder
(including the Steam root itself). Handles the current format
("libraryfolders" { "0" { "path" "D:\\SteamLibrary" } }) and the legacy
numeric format ("1" "D:\\SteamLibrary2"). Missing or unreadable VDF files
simply yield the Steam root.
#>
function Get-SteamLibraries([string]$Root) {
    $libraries = New-Object 'System.Collections.Generic.List[string]'
    if (-not $Root) { return $libraries.ToArray() }
    Add-UniquePath -List $libraries -Candidate $Root

    $vdf = Join-Path $Root 'steamapps\libraryfolders.vdf'
    if (-not (Test-Path -LiteralPath $vdf -PathType Leaf)) { return $libraries.ToArray() }

    try {
        $text = [System.IO.File]::ReadAllText($vdf)
    } catch {
        return $libraries.ToArray()
    }

    $paths = New-Object 'System.Collections.Generic.List[string]'
    foreach ($match in [regex]::Matches($text, '"path"\s+"([^"]+)"')) {
        # VDF escapes backslashes ("D:\\SteamLibrary").
        Add-UniquePath -List $paths -Candidate ($match.Groups[1].Value -replace '\\\\', '\')
    }
    foreach ($match in [regex]::Matches($text, '(?m)^[ \t]*"\d+"[ \t]+"([A-Za-z]:[^"]*)"')) {
        Add-UniquePath -List $paths -Candidate ($match.Groups[1].Value -replace '\\\\', '\')
    }

    # Keep the root first, then each existing library from the VDF.
    foreach ($path in $paths) {
        if (Test-Path -LiteralPath $path -PathType Container) {
            $resolved = (Get-Item -LiteralPath $path).FullName
            Add-UniquePath -List $libraries -Candidate $resolved
        }
    }
    return $libraries.ToArray()
}

function Find-Cs2CfgDirs {
    param(
        [string[]]$SteamRoots
    )
    $found = New-Object 'System.Collections.Generic.List[object]'
    $searched = New-Object 'System.Collections.Generic.List[string]'
    foreach ($root in $SteamRoots) {
        foreach ($library in @(Get-SteamLibraries $root)) {
            $game = Join-Path $library $Cs2Relative
            $cfg = Join-Path $game $Cs2CfgRelative
            Add-UniquePath -List $searched -Candidate $cfg
            if (Test-Path -LiteralPath $cfg -PathType Container) {
                $found.Add([pscustomobject]@{
                    CfgDir  = (Get-Item -LiteralPath $cfg).FullName
                    Library = $library
                })
            }
        }
    }
    return [pscustomobject]@{ Found = $found.ToArray(); Searched = $searched.ToArray() }
}

# ---------------------------------------------------------------------------
# Resolve the source config
# ---------------------------------------------------------------------------

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $SourceCfg) {
    $SourceCfg = Join-Path $repoRoot $ConfigName
}
if (-not (Test-Path -LiteralPath $SourceCfg -PathType Leaf)) {
    Fail "GSI config source not found: $SourceCfg" 1
}
$SourceCfg = (Resolve-Path -LiteralPath $SourceCfg).Path
$sourceHash = (Get-FileHash -LiteralPath $SourceCfg -Algorithm SHA256).Hash

# ---------------------------------------------------------------------------
# Resolve the target CS2 cfg directory
# ---------------------------------------------------------------------------

$chosenCfgDir = $null

if ($CfgDir) {
    if (-not (Test-Path -LiteralPath $CfgDir -PathType Container)) {
        Fail "CfgDir does not exist or is not a directory: $CfgDir" 1
    }
    $chosenCfgDir = (Resolve-Path -LiteralPath $CfgDir).Path
    Write-Note "using explicit cfg directory: $chosenCfgDir"
} else {
    $steamRoots = $null
    if ($SteamDir) {
        if (-not (Test-Path -LiteralPath $SteamDir -PathType Container)) {
            Fail "SteamDir does not exist or is not a directory: $SteamDir" 1
        }
        $steamRoots = @((Get-Item -LiteralPath $SteamDir).FullName)
        Write-Note "using explicit Steam root: $($steamRoots[0])"
    } else {
        $steamRoots = @(Get-RegistrySteamRoots)
    }

    if ($steamRoots.Count -eq 0) {
        Fail ("Steam was not found (registry and default folders). Install Steam and Counter-Strike 2, " +
            "or pass -CfgDir '<...>\steamapps\common\Counter-Strike Global Offensive\game\csgo\cfg'.") 1
    }

    $discovery = Find-Cs2CfgDirs -SteamRoots $steamRoots
    $foundDirs = @($discovery.Found)
    if ($foundDirs.Count -eq 0) {
        $checked = ($steamRoots -join '; ')
        $tried = (@($discovery.Searched) | ForEach-Object { "  $_" }) -join [Environment]::NewLine
        Fail ("Counter-Strike 2 cfg directory was not found. Steam root(s): $checked." +
            [Environment]::NewLine + "Checked:" + [Environment]::NewLine + $tried +
            [Environment]::NewLine + "Install CS2, or pass -CfgDir '<...>\game\csgo\cfg'.") 1
    }
    if ($foundDirs.Count -gt 1) {
        $lines = ($foundDirs | ForEach-Object { "  $($_.CfgDir)" }) -join [Environment]::NewLine
        Fail ("found more than one CS2 cfg directory; pass -CfgDir to choose one:" + [Environment]::NewLine + $lines) 1
    }
    $chosenCfgDir = $foundDirs[0].CfgDir
    Write-Note "detected CS2 cfg directory: $chosenCfgDir"
}

$target = Join-Path $chosenCfgDir $ConfigName
Write-Note "source: $SourceCfg"
Write-Note "target: $target"

$legacy = Join-Path $chosenCfgDir $LegacyName
if (Test-Path -LiteralPath $legacy -PathType Leaf) {
    Write-Warn "legacy config still present: $legacy - remove it so GSI is not sent twice."
}

# ---------------------------------------------------------------------------
# Install (or refuse / report)
# ---------------------------------------------------------------------------

$backup = $null

if (Test-Path -LiteralPath $target -PathType Leaf) {
    $targetHash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
    if ($targetHash -eq $sourceHash) {
        Write-Note "already up to date (sha256 $($sourceHash.Substring(0, 12))). Restart CS2 if it is running."
        exit 0
    }
    if (-not $Force) {
        [Console]::Error.WriteLine("[chudhud] error: $target exists and differs from $SourceCfg.")
        [Console]::Error.WriteLine("[chudhud] rerun with -Force to replace it; the old file is backed up next to it.")
        exit 2
    }

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backup = "$target.bak-$stamp"
    $suffix = 2
    while (Test-Path -LiteralPath $backup) {
        $backup = "$target.bak-$stamp-$suffix"
        $suffix += 1
    }
    if ($Simulate) {
        Write-Host "What if: Back up existing GSI config -> $backup"
    } else {
        try {
            Copy-Item -LiteralPath $target -Destination $backup -Force
        } catch {
            Fail "could not back up $target to $backup : $($_.Exception.Message)" 1
        }
    }
}

if ($Simulate) {
    Write-Host "What if: Copy ChudHUD GSI config -> $target"
    Write-Note "WhatIf: no files were changed."
    exit 0
}

try {
    Copy-Item -LiteralPath $SourceCfg -Destination $target -Force
} catch {
    Fail "could not copy $SourceCfg to $target : $($_.Exception.Message)" 1
}
$installedHash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
if ($installedHash -ne $sourceHash) {
    Fail "copy verification failed for $target (hash mismatch)" 1
}
if ($backup) {
    Write-Note "backed up previous config: $backup"
}
Write-Note "installed GSI config: $target (sha256 $($sourceHash.Substring(0, 12)))"

Write-Note "next: restart CS2 (GSI configs load at launch), then start a demo or spectate."
exit 0
