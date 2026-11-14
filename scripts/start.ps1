<#
.SYNOPSIS
  Start the clipper review UI on http://localhost:8765 and open it in the browser.

.PARAMETER Port
  Port for the review UI (default 8765).
.PARAMETER NoBrowser
  Do not open the browser (for testing).
#>
[CmdletBinding()]
param(
  [int]$Port = 8765,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Root = Split-Path -Parent $PSScriptRoot
$Tools = Join-Path $Root 'tools'
$Url = "http://localhost:$Port"
# The server listens on 127.0.0.1; probing "localhost" can first try ::1 and stall ~2 s.
$ProbeUrl = "http://127.0.0.1:$Port"
Set-Location $Root
try { $Host.UI.RawUI.WindowTitle = "clipper - $Url" } catch {}

function Test-Up {
  try {
    Invoke-WebRequest -Uri $ProbeUrl -UseBasicParsing -TimeoutSec 5 | Out-Null
    return $true
  } catch [System.Net.WebException] {
    # Any HTTP answer (even an error status) means something is listening.
    return ($null -ne $_.Exception.Response)
  } catch { return $false }
}

function Open-Browser {
  if ($NoBrowser) { Write-Host "(-NoBrowser: not opening $Url)"; return }
  Start-Process $Url
}

function Need-Setup([string]$why) {
  Write-Host ''
  Write-Host "clipper is not set up yet: $why" -ForegroundColor Red
  Write-Host 'Please run setup.bat first (double-click it in the clipper folder), then start.bat again.' -ForegroundColor Yellow
  exit 1
}

# Already running? Just open it.
if (Test-Up) {
  Write-Host "clipper is already running at $Url" -ForegroundColor Green
  Open-Browser
  exit 0
}

# Find Node: portable tools\node first, then PATH.
$NodeDir = Join-Path $Tools 'node'
$NodeExe = Join-Path $NodeDir 'node.exe'
if (Test-Path -LiteralPath $NodeExe) {
  $env:Path = $NodeDir + ';' + $env:Path
} else {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $cmd) { Need-Setup 'Node.js not found (tools\node or PATH)' }
  $NodeExe = $cmd.Source
}
if (-not (Test-Path -LiteralPath (Join-Path $Root 'node_modules\tsx\dist\cli.mjs'))) { Need-Setup 'node_modules is missing' }
if (-not (Test-Path -LiteralPath $Tools)) { Need-Setup 'the tools folder is missing' }
$ff = Test-Path -LiteralPath (Join-Path $Tools 'ffmpeg\bin\ffmpeg.exe')
if (-not $ff -and -not (Get-Command ffmpeg.exe -ErrorAction SilentlyContinue)) { Need-Setup 'ffmpeg not found (tools\ffmpeg\bin)' }

Write-Host "Starting clipper at $Url ..." -ForegroundColor Cyan
Write-Host 'To stop clipper: close this window, or press Ctrl+C in it.' -ForegroundColor Yellow
Write-Host ''

# Same console, so the server log shows here and Ctrl+C / closing the window stops it.
$proc = Start-Process -FilePath $NodeExe -WorkingDirectory $Root -NoNewWindow -PassThru `
  -ArgumentList @('node_modules/tsx/dist/cli.mjs', 'src/cli.ts', 'serve', '--port', "$Port")
$null = $proc.Handle   # PS 5.1: keep the handle so ExitCode is available after exit

$deadline = (Get-Date).AddSeconds(90)
$up = $false
while ((Get-Date) -lt $deadline) {
  if ($proc.HasExited) { break }
  if (Test-Up) { $up = $true; break }
  Start-Sleep -Milliseconds 500
}

if ($up) {
  Write-Host ''
  Write-Host "clipper is running: $Url   (close this window or press Ctrl+C to stop)" -ForegroundColor Green
  Write-Host ''
  Open-Browser
} elseif (-not $proc.HasExited) {
  Write-Host "Server has not answered on $Url yet; it may still be starting. Open $Url in your browser in a moment." -ForegroundColor Yellow
}

$proc.WaitForExit()
Write-Host ''
if ($proc.ExitCode -ne 0) {
  Write-Host "clipper stopped with exit code $($proc.ExitCode). See the messages above." -ForegroundColor Red
  exit $proc.ExitCode
}
Write-Host 'clipper stopped.'
exit 0
