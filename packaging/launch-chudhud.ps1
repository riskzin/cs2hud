#requires -Version 5.1
<#
.SYNOPSIS
One-command launcher for a ChudHUD source checkout on Windows.

.DESCRIPTION
Builds (unless -NoBuild), makes sure the local ChudHUD server is running on
127.0.0.1:<Port>, then opens the control room. This is the source-tree
prototype of the packaged app's supervisor.

Modes:
  control (default)  ensure server, open /control in the browser (or Electron
                     window with -Electron)
  layer              ensure server, then run the Electron click-through layer
                     overlay in the foreground (npm run layer)
  status             print server health, pid file and log path
  stop               stop the server recorded in the pid file

The server runs hidden in the background and keeps running when the control
window closes; use -Mode stop. Logs and the pid file live under
apps\server\data by default (gitignored) and can be moved with -LogDir and
-PidFile. Environment variables such as STATE_FILE, OBS_WS_URL,
OBS_WS_PASSWORD, MOCK and CS2_CONSOLE are passed through to the server.

.PARAMETER Mode
control, layer, status or stop. Defaults to control.

.PARAMETER Port
Server port; defaults to 31982.

.PARAMETER NoBuild
Skip `npm run build` (requires an existing apps\server\public\index.html).

.PARAMETER NoOpen
Control mode only: start/verify the server without opening a window or tab.

.PARAMETER Electron
Control mode only: open the control room in the Electron window
(npm run layer:control) instead of the default browser.

.PARAMETER Display
Layer mode only: display index passed to the layer (0 is primary).

.PARAMETER LogDir
Directory for server.out.log / server.err.log. Default
<repo>\apps\server\data\logs.

.PARAMETER PidFile
File recording the server pid/port. Default <repo>\apps\server\data\server.pid.

.EXAMPLE
packaging\launch-chudhud.cmd

.EXAMPLE
packaging\launch-chudhud.cmd -Mode layer -Display 1

.EXAMPLE
packaging\launch-chudhud.cmd -Mode status ; packaging\launch-chudhud.cmd -Mode stop

.NOTES
Exit codes: 0 = success / running; 1 = failure / not running / nothing stopped.
#>
[CmdletBinding()]
param(
    [ValidateSet('control', 'layer', 'stop', 'status')]
    [string]$Mode = 'control',

    [ValidateRange(1, 65535)]
    [int]$Port = 31982,

    [switch]$NoBuild,
    [switch]$NoOpen,
    [switch]$Electron,

    [ValidateRange(0, 32)]
    [int]$Display = 0,

    [string]$LogDir,
    [string]$PidFile
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
if (-not $LogDir) { $LogDir = Join-Path $RepoRoot 'apps\server\data\logs' }
if (-not $PidFile) { $PidFile = Join-Path $RepoRoot 'apps\server\data\server.pid' }
if (-not [System.IO.Path]::IsPathRooted($LogDir)) { $LogDir = Join-Path $RepoRoot $LogDir }
if (-not [System.IO.Path]::IsPathRooted($PidFile)) { $PidFile = Join-Path $RepoRoot $PidFile }

$ServerUrl = "http://127.0.0.1:$Port"
$PublicIndex = Join-Path $RepoRoot 'apps\server\public\index.html'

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

function Get-Npm {
    $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if (-not $npm) {
        Fail 'npm.cmd was not found on PATH. Install Node.js 20+ (npm.cmd avoids PowerShell execution-policy blocks on npm.ps1).' 1
    }
    return $npm.Source
}

function Get-Health([int]$CheckPort) {
    try {
        $health = Invoke-RestMethod -Uri "http://127.0.0.1:$CheckPort/api/health" -TimeoutSec 2 -ErrorAction Stop
    } catch {
        return $null
    }
    if (-not $health) { return $null }
    $names = @($health.PSObject.Properties | ForEach-Object { $_.Name })
    if (($names -contains 'ok') -and ($names -contains 'uptime') -and ($health.ok -eq $true)) {
        return $health
    }
    return $null
}

function Read-PidInfo {
    if (-not (Test-Path -LiteralPath $PidFile -PathType Leaf)) { return $null }
    try {
        $info = Get-Content -LiteralPath $PidFile -Raw | ConvertFrom-Json
    } catch {
        return $null
    }
    if (-not $info) { return $null }
    $names = @($info.PSObject.Properties | ForEach-Object { $_.Name })
    if ($names -contains 'pid') { return $info }
    return $null
}

function Get-LogTail([string]$Path, [int]$Lines) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return '' }
    $tail = @(Get-Content -LiteralPath $Path -Tail $Lines -ErrorAction SilentlyContinue)
    if ($tail.Count -eq 0) { return '' }
    return [Environment]::NewLine + "--- $Path" + [Environment]::NewLine + ($tail -join [Environment]::NewLine)
}

function Invoke-BuildIfNeeded {
    if ($NoBuild) {
        if (-not (Test-Path -LiteralPath $PublicIndex -PathType Leaf)) {
            Fail "apps\server\public\index.html is missing and -NoBuild was given. Run without -NoBuild (or run npm run build) first." 1
        }
        return
    }
    $npm = Get-Npm
    Push-Location $RepoRoot
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot 'node_modules') -PathType Container)) {
            Write-Note 'node_modules missing; running npm install...'
            & $npm install
            if ($LASTEXITCODE -ne 0) { Fail 'npm install failed' 1 }
        }
        Write-Note 'building overlay and checking server (npm run build)...'
        & $npm run build
        if ($LASTEXITCODE -ne 0) { Fail 'npm run build failed' 1 }
    } finally {
        Pop-Location
    }
    if (-not (Test-Path -LiteralPath $PublicIndex -PathType Leaf)) {
        Fail 'npm run build finished but apps\server\public\index.html is still missing.' 1
    }
}

function Start-ChudServer {
    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) {
        Fail 'Node.js was not found on PATH. Install Node.js 20+ from https://nodejs.org and retry.' 1
    }
    $serverCwd = Join-Path $RepoRoot 'apps\server'
    $entry = Join-Path $serverCwd 'src\index.ts'
    if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) {
        Fail "server entry not found: $entry" 1
    }
    if (-not (Test-Path -LiteralPath $PublicIndex -PathType Leaf)) {
        Fail 'apps\server\public\index.html is missing. Run without -NoBuild (or run npm run build) first.' 1
    }

    New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
    $outLog = Join-Path $LogDir 'server.out.log'
    $errLog = Join-Path $LogDir 'server.err.log'
    foreach ($file in @($outLog, $errLog)) {
        if (Test-Path -LiteralPath $file) {
            Move-Item -LiteralPath $file -Destination ($file -replace '\.log$', '.prev.log') -Force -ErrorAction SilentlyContinue
        }
    }

    $hadPort = Test-Path Env:PORT
    $previousPort = $env:PORT
    $env:PORT = [string]$Port
    try {
        $proc = Start-Process -FilePath $node.Source `
            -ArgumentList @('--import', 'tsx', 'src/index.ts') `
            -WorkingDirectory $serverCwd `
            -WindowStyle Hidden `
            -PassThru `
            -RedirectStandardOutput $outLog `
            -RedirectStandardError $errLog
    } catch {
        Fail "could not start server: $($_.Exception.Message)" 1
    } finally {
        if ($hadPort) { $env:PORT = $previousPort } else { Remove-Item Env:PORT -ErrorAction SilentlyContinue }
    }

    $health = $null
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
        if ($proc.HasExited) { break }
        $health = Get-Health $Port
        if ($health) { break }
        Start-Sleep -Milliseconds 400
    }

    if (-not $health) {
        $detail = (Get-LogTail $errLog 15) + (Get-LogTail $outLog 15)
        if (-not $proc.HasExited) {
            Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        }
        Fail "server did not become healthy on $ServerUrl within 30s.$detail" 1
    }

    $pidDir = Split-Path -Parent $PidFile
    if ($pidDir) { New-Item -ItemType Directory -Force -Path $pidDir | Out-Null }
    [pscustomobject]@{
        pid       = $proc.Id
        port      = $Port
        startedAt = (Get-Date).ToString('o')
        repo      = $RepoRoot
    } | ConvertTo-Json | Set-Content -LiteralPath $PidFile -Encoding ASCII

    Write-Note "server started (pid $($proc.Id), $ServerUrl)"
    Write-Note "log: $outLog"
    return $health
}

function Ensure-Server {
    $health = Get-Health $Port
    if ($health) {
        $info = Read-PidInfo
        if ($info -and ($info.PSObject.Properties.Name -contains 'pid') -and ($info.PSObject.Properties.Name -contains 'port') -and ([int]$info.port -eq $Port)) {
            Write-Note "server already running on $ServerUrl (pid $($info.pid))"
        } else {
            Write-Note "server already running on $ServerUrl"
        }
        return $health
    }
    return Start-ChudServer
}

function Open-ControlWindow {
    $npm = Get-Npm
    $layerDir = Join-Path $RepoRoot 'apps\layer'
    $layerMain = Join-Path $layerDir 'dist\main.js'
    if (-not (Test-Path -LiteralPath $layerMain -PathType Leaf)) {
        Write-Note 'building Electron layer (tsc)...'
        Push-Location $RepoRoot
        try {
            & $npm --workspace @chudhud/layer run build
            if ($LASTEXITCODE -ne 0) { Fail 'Electron layer build failed' 1 }
        } finally {
            Pop-Location
        }
    }
    $electron = Join-Path $RepoRoot 'node_modules\.bin\electron.cmd'
    if (-not (Test-Path -LiteralPath $electron -PathType Leaf)) {
        Fail 'Electron is not installed in node_modules. Run npm install, or omit -Electron to use the browser.' 1
    }
    $electronArgs = @('.', '--control', '--server', $ServerUrl)
    Start-Process -FilePath $electron -ArgumentList $electronArgs -WorkingDirectory $layerDir | Out-Null
    Write-Note "opened Electron control window: $ServerUrl/control"
}

function Show-Status {
    $health = Get-Health $Port
    $pidText = 'none'
    if (Test-Path -LiteralPath $PidFile -PathType Leaf) {
        $info = Read-PidInfo
        if ($info) {
            $portText = if ($info.PSObject.Properties.Name -contains 'port') { [string]$info.port } else { '?' }
            $startedText = if ($info.PSObject.Properties.Name -contains 'startedAt') { [string]$info.startedAt } else { '?' }
            $pidText = "pid $($info.pid), port $portText, started $startedText"
        } else {
            $pidText = 'unreadable pid file'
        }
    }
    if ($health) {
        $uptime = [math]::Round([double]$health.uptime, 1)
        Write-Note "server: RUNNING on $ServerUrl (source=$($health.source), clients=$($health.clients), uptime=${uptime}s)"
        Write-Note "pid file: $PidFile ($pidText)"
        Write-Note "logs: $(Join-Path $LogDir 'server.out.log')"
        exit 0
    }
    Write-Note "server: NOT RUNNING on $ServerUrl (pid file: $pidText)"
    exit 1
}

function Stop-ChudServer {
    $health = Get-Health $Port
    $info = Read-PidInfo

    if (-not $info) {
        if (Test-Path -LiteralPath $PidFile -PathType Leaf) {
            Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
            Write-Warn "removed unreadable pid file: $PidFile"
        }
        if ($health) {
            Write-Warn "a ChudHUD server is answering on $ServerUrl but no pid file was found at $PidFile; not stopping it."
            exit 1
        }
        Write-Note 'server is not running.'
        exit 0
    }

    $serverPid = [int]$info.pid
    $proc = Get-Process -Id $serverPid -ErrorAction SilentlyContinue
    if (-not $proc) {
        Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
        Write-Note "server was not running (removed stale pid file for pid $serverPid)."
        exit 0
    }

    $commandLine = ''
    try {
        $cim = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $serverPid" -ErrorAction Stop
        if ($cim -and $cim.CommandLine) { $commandLine = [string]$cim.CommandLine }
    } catch {
        $commandLine = ''
    }
    $isChudServer = ($commandLine -match 'src[\\/]index\.ts') -or ($commandLine -match 'server\.mjs')
    if (-not $isChudServer) {
        Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
        Write-Warn "pid $serverPid is not a ChudHUD server process; removed the stale pid file and killed nothing."
        exit 1
    }

    Stop-Process -Id $serverPid -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 300
    Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
    Write-Note "server stopped (pid $serverPid)."
    exit 0
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

$version = 'unknown'
$pkgFile = Join-Path $RepoRoot 'package.json'
if (Test-Path -LiteralPath $pkgFile -PathType Leaf) {
    try { $version = [string](Get-Content -LiteralPath $pkgFile -Raw | ConvertFrom-Json).version } catch { }
}
Write-Note "ChudHUD $version launcher (mode=$Mode, port=$Port)"

if ($Mode -eq 'status') { Show-Status }
if ($Mode -eq 'stop') { Stop-ChudServer }

Invoke-BuildIfNeeded

if ($Mode -eq 'control') {
    Ensure-Server | Out-Null
    if ($NoOpen) {
        Write-Note "control room: $ServerUrl/control (not opened: -NoOpen)"
        exit 0
    }
    if ($Electron) {
        Open-ControlWindow
        exit 0
    }
    Start-Process $ServerUrl'/control'
    Write-Note "opened control room in the default browser: $ServerUrl/control"
    exit 0
}

if ($Mode -eq 'layer') {
    Ensure-Server | Out-Null
    $npm = Get-Npm
    Write-Note "starting Electron layer on display $Display (server stays up after the layer exits)"
    Push-Location $RepoRoot
    try {
        & $npm run layer -- --display=$Display --server=$ServerUrl
        $layerCode = $LASTEXITCODE
    } finally {
        Pop-Location
    }
    Write-Note "layer exited (code $layerCode). Server is still running on $ServerUrl; stop it with: packaging\launch-chudhud.cmd -Mode stop"
    exit $layerCode
}
