<#
.SYNOPSIS
  One-time setup for clipper on Windows: downloads the portable tools into tools\, installs
  npm packages, creates .env and videos\, then runs `clipper doctor`.

.DESCRIPTION
  Safe to re-run: every step is skipped when its files are already in place.
  Downloads only from the official sources listed in INSTALL.md
  (nodejs.org, gyan.dev / its GitHub mirror, GitHub releases, huggingface.co).

.PARAMETER SkipModel
  Do not download the ~1.6 GB whisper model (ggml-large-v3-turbo.bin).
.PARAMETER Cpu
  Force the CPU-only whisper.cpp build even when an NVIDIA GPU is present.
.PARAMETER Football
  Also download Tesseract eng.traineddata (needed only by the football profile).
.PARAMETER UpdatePackages
  Run `npm install` even when node_modules already exists (e.g. after updating the code).
.PARAMETER DryRun
  Print what would be downloaded and where; download and change nothing.
#>
[CmdletBinding()]
param(
  [switch]$SkipModel,
  [switch]$Cpu,
  [switch]$Football,
  [switch]$UpdatePackages,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Root = Split-Path -Parent $PSScriptRoot
$Tools = Join-Path $Root 'tools'
$TmpDir = Join-Path $Tools '.download'
Set-Location $Root

$script:Failures = New-Object System.Collections.Generic.List[string]
$script:StepNo = 0
$TotalSteps = 10

# --- pinned fallbacks, used only when an "latest" lookup fails -------------------------------
$NodeFallbackVersion  = 'v22.11.0'
$WhisperFallbackTag   = 'v1.9.2'
$FfmpegPrimaryUrl     = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'
$YtDlpFallbackUrl     = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
$ModelUrl             = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin'
$FaceModelUrls        = @(
  'https://github.com/onnx/models/raw/main/validated/vision/body_analysis/ultraface/models/version-RFB-320.onnx',
  'https://github.com/onnx/models/raw/main/vision/body_analysis/ultraface/models/version-RFB-320.onnx'
)
$TessdataUrl          = 'https://github.com/tesseract-ocr/tessdata_fast/raw/main/eng.traineddata'

# --- helpers ---------------------------------------------------------------------------------
function Step([string]$title) {
  $script:StepNo++
  Write-Host ''
  Write-Host ("[{0}/{1}] {2}" -f $script:StepNo, $TotalSteps, $title) -ForegroundColor Cyan
}
function Info([string]$msg) { Write-Host "      $msg" }
function Ok([string]$msg)   { Write-Host "      OK: $msg" -ForegroundColor Green }
function Skip([string]$msg) { Write-Host "      already present: $msg (skipped)" -ForegroundColor DarkGray }
function Would([string]$msg) { Write-Host "      [dry run] would $msg" -ForegroundColor Yellow }
function Fail([string]$what, [string]$manual, [string]$err) {
  Write-Host "      FAILED: $what" -ForegroundColor Red
  if ($err) { Write-Host "      reason: $err" -ForegroundColor Red }
  if ($manual) { Write-Host "      download it by hand from: $manual" -ForegroundColor Red }
  $script:Failures.Add("$what  ->  $manual")
}

function Ensure-Dir([string]$p) {
  if (-not (Test-Path -LiteralPath $p)) { New-Item -ItemType Directory -Force -Path $p | Out-Null }
}

# Download $url to a temp file under tools\.download, return the temp path.
function Download([string]$url, [string]$name) {
  Ensure-Dir $TmpDir
  $tmp = Join-Path $TmpDir ($name + '.part')
  if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
  Info "downloading $url"
  Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing
  if (-not (Test-Path -LiteralPath $tmp)) { throw "download produced no file" }
  $mb = [math]::Round((Get-Item -LiteralPath $tmp).Length / 1MB, 1)
  Info "downloaded $mb MB"
  return $tmp
}

# Move a downloaded temp file to its final place (replacing nothing that exists).
function Place([string]$tmp, [string]$dest) {
  Ensure-Dir (Split-Path -Parent $dest)
  Move-Item -LiteralPath $tmp -Destination $dest -Force
}

function Expand-Zip([string]$zip, [string]$dir) {
  if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $dir)
}

# Latest release of a GitHub repo, or $null when the API cannot be reached.
function Get-GitHubRelease([string]$repo) {
  try {
    return Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -UseBasicParsing -Headers @{ 'User-Agent' = 'clipper-setup' }
  } catch {
    Info "GitHub API lookup for $repo failed ($($_.Exception.Message)); using pinned fallback"
    return $null
  }
}

# Recent releases of a GitHub repo, newest first; empty when the API cannot be reached.
function Get-GitHubReleases([string]$repo) {
  try {
    # PS 5.1 emits the JSON array as one object; enumerate it so callers get one item per release.
    $list = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases?per_page=30" -UseBasicParsing -Headers @{ 'User-Agent' = 'clipper-setup' }
    $out = @()
    foreach ($r in $list) { if (-not $r.draft) { $out += $r } }
    # Stable releases first (newest first), then pre-releases (newest first).
    return @($out | Where-Object { -not $_.prerelease }) + @($out | Where-Object { $_.prerelease })
  } catch {
    Info "GitHub API lookup for $repo failed ($($_.Exception.Message)); using pinned fallback"
    return @()
  }
}

function Get-NodeOnPath {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $cmd) { return $null }
  try {
    $v = (& $cmd.Source --version) 2>$null
    if ($v -match '^v(\d+)\.') { if ([int]$Matches[1] -ge 22) { return $cmd.Source } }
  } catch {}
  return $null
}

function Test-Nvidia {
  $smi = Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue
  if (-not $smi) { return $false }
  try {
    $out = & $smi.Source -L 2>$null
    return ($LASTEXITCODE -eq 0 -and ($out | Out-String) -match 'GPU')
  } catch { return $false }
}

Write-Host "clipper setup  ($Root)" -ForegroundColor White
if ($DryRun) { Write-Host 'DRY RUN: nothing will be downloaded or changed.' -ForegroundColor Yellow }

# --- 1. Node.js ------------------------------------------------------------------------------
Step 'Node.js 22+'
$PortableNode = Join-Path $Tools 'node\node.exe'
$SystemNode = Get-NodeOnPath
$UsePortableNode = $false
if (Test-Path -LiteralPath $PortableNode) {
  Skip 'tools\node\node.exe'
  $UsePortableNode = $true
} elseif ($SystemNode) {
  Skip "Node $((& $SystemNode --version)) on PATH ($SystemNode)"
} else {
  $UsePortableNode = $true
  $manual = 'https://nodejs.org/en/download (Windows x64 .zip, unzip into tools\node)'
  $ver = $null
  try {
    $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -UseBasicParsing
    $ver = ($index | Where-Object { $_.version -like 'v22.*' } | Select-Object -First 1).version
  } catch { Info "nodejs.org version lookup failed; using pinned $NodeFallbackVersion" }
  if (-not $ver) { $ver = $NodeFallbackVersion }
  $url = "https://nodejs.org/dist/$ver/node-$ver-win-x64.zip"
  if ($DryRun) {
    Would "download $url -> tools\node\"
  } else {
    try {
      $zip = Download $url 'node.zip'
      $x = Join-Path $TmpDir 'node'
      Expand-Zip $zip $x
      $inner = Get-ChildItem -LiteralPath $x -Directory | Select-Object -First 1
      Move-Item -LiteralPath $inner.FullName -Destination (Join-Path $Tools 'node')
      Remove-Item -LiteralPath $zip, $x -Recurse -Force -ErrorAction SilentlyContinue
      if (-not (Test-Path -LiteralPath $PortableNode)) { throw 'tools\node\node.exe missing after unzip' }
      Ok "Node $ver -> tools\node"
    } catch { Fail 'Node.js' $manual $_.Exception.Message; $UsePortableNode = $false }
  }
}

# --- 2. ffmpeg -------------------------------------------------------------------------------
Step 'ffmpeg + ffprobe'
$FfDir = Join-Path $Tools 'ffmpeg'
$FfExe = Join-Path $FfDir 'bin\ffmpeg.exe'
$FpExe = Join-Path $FfDir 'bin\ffprobe.exe'
if ((Test-Path -LiteralPath $FfExe) -and (Test-Path -LiteralPath $FpExe)) {
  Skip 'tools\ffmpeg\bin\ffmpeg.exe, ffprobe.exe'
} else {
  $manual = 'https://www.gyan.dev/ffmpeg/builds/ ("release essentials" zip, unzip so tools\ffmpeg\bin\ffmpeg.exe exists)'
  if ($DryRun) {
    Would "download $FfmpegPrimaryUrl (fallback: github.com/GyanD/codexffmpeg latest release) -> tools\ffmpeg\"
  } else {
    try {
      $zip = $null
      try { $zip = Download $FfmpegPrimaryUrl 'ffmpeg.zip' } catch {
        Info "gyan.dev failed ($($_.Exception.Message)); trying the GitHub mirror"
        $rel = Get-GitHubRelease 'GyanD/codexffmpeg'
        if (-not $rel) { throw 'no ffmpeg source reachable' }
        $asset = $rel.assets | Where-Object { $_.name -like '*essentials_build.zip' } | Select-Object -First 1
        if (-not $asset) { throw 'essentials zip not found in GitHub mirror release' }
        $zip = Download $asset.browser_download_url 'ffmpeg.zip'
      }
      $x = Join-Path $TmpDir 'ffmpeg'
      Expand-Zip $zip $x
      $bin = Get-ChildItem -LiteralPath $x -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
      if (-not $bin) { throw 'ffmpeg.exe not found in the zip' }
      $inner = Split-Path -Parent $bin.Directory.FullName   # the folder that holds bin\
      if (Test-Path -LiteralPath $FfDir) {
        # tools\ffmpeg exists but is incomplete: only fill in bin\
        Ensure-Dir (Join-Path $FfDir 'bin')
        Copy-Item -Path (Join-Path $bin.Directory.FullName '*') -Destination (Join-Path $FfDir 'bin') -Force
      } else {
        Move-Item -LiteralPath $inner -Destination $FfDir
      }
      Remove-Item -LiteralPath $zip, $x -Recurse -Force -ErrorAction SilentlyContinue
      if (-not ((Test-Path -LiteralPath $FfExe) -and (Test-Path -LiteralPath $FpExe))) { throw 'ffmpeg.exe/ffprobe.exe missing after unzip' }
      Ok 'tools\ffmpeg\bin'
    } catch { Fail 'ffmpeg' $manual $_.Exception.Message }
  }
}

# --- 3. whisper.cpp --------------------------------------------------------------------------
Step 'whisper.cpp (whisper-cli)'
$WhDir = Join-Path $Tools 'whisper'
$WhExe = Join-Path $WhDir 'whisper-cli.exe'
if (Test-Path -LiteralPath $WhExe) {
  Skip 'tools\whisper\whisper-cli.exe'
} else {
  $gpu = $false
  if (-not $Cpu) { $gpu = Test-Nvidia }
  if ($gpu) { Info 'NVIDIA GPU found: using the CUDA build' } else { Info 'using the CPU build' }
  $manual = 'https://github.com/ggml-org/whisper.cpp/releases (whisper-cublas-12.*-bin-x64.zip with NVIDIA, else whisper-bin-x64.zip; unzip into tools\whisper)'
  $url = $null
  if ($DryRun) {
    if ($gpu) { $pat = 'the CUDA 12 zip (whisper-bin-win-cuda-12.*-x64.zip / whisper-cublas-12.*-bin-x64.zip)' } else { $pat = 'whisper-bin-x64.zip' }
    Would "download $pat from the newest github.com/ggml-org/whisper.cpp release that has it (fallback $WhisperFallbackTag) -> tools\whisper\"
  } else {
    try {
      # The "latest" tagged release sometimes has no binaries (they are attached to build
      # releases like b5454), so take the newest stable release that has the zip we need,
      # else the newest pre-release that has it.
      # CUDA zip names seen: whisper-cublas-12.4.0-bin-x64.zip, whisper-bin-win-cuda-12.4.0-x64.zip
      $rels = @(Get-GitHubReleases 'ggml-org/whisper.cpp')
      foreach ($rel in $rels) {
        if ($gpu) {
          $asset = $rel.assets | Where-Object { $_.name -like 'whisper-cublas-12.*-bin-x64.zip' -or $_.name -like 'whisper-bin-win-cuda-12.*-x64.zip' } | Sort-Object name -Descending | Select-Object -First 1
        } else {
          $asset = $rel.assets | Where-Object { $_.name -eq 'whisper-bin-x64.zip' } | Select-Object -First 1
        }
        if ($asset) { $url = $asset.browser_download_url; Info "using whisper.cpp $($rel.tag_name): $($asset.name)"; break }
      }
      if (-not $url) {
        if ($gpu) { $name = 'whisper-cublas-12.4.0-bin-x64.zip' } else { $name = 'whisper-bin-x64.zip' }
        $url = "https://github.com/ggml-org/whisper.cpp/releases/download/$WhisperFallbackTag/$name"
      }
      $zip = Download $url 'whisper.zip'
      $x = Join-Path $TmpDir 'whisper'
      Expand-Zip $zip $x
      $cli = Get-ChildItem -LiteralPath $x -Recurse -Filter 'whisper-cli.exe' | Select-Object -First 1
      if (-not $cli) { throw 'whisper-cli.exe not found in the zip' }
      Ensure-Dir $WhDir
      Copy-Item -Path (Join-Path $cli.Directory.FullName '*') -Destination $WhDir -Recurse -Force
      Remove-Item -LiteralPath $zip, $x -Recurse -Force -ErrorAction SilentlyContinue
      if (-not (Test-Path -LiteralPath $WhExe)) { throw 'tools\whisper\whisper-cli.exe missing after unzip' }
      Ok "tools\whisper  ($url)"
    } catch { Fail 'whisper.cpp' $manual $_.Exception.Message }
  }
}

# --- 4. whisper model ------------------------------------------------------------------------
Step 'Whisper model ggml-large-v3-turbo.bin (~1.6 GB)'
$ModelPath = Join-Path $Tools 'whisper-models\ggml-large-v3-turbo.bin'
if (Test-Path -LiteralPath $ModelPath) {
  Skip 'tools\whisper-models\ggml-large-v3-turbo.bin'
} elseif ($SkipModel) {
  Info 'skipped (-SkipModel). Transcripts and captions will not work until it is downloaded.'
} elseif ($DryRun) {
  Would "download $ModelUrl -> tools\whisper-models\ggml-large-v3-turbo.bin"
} else {
  $manual = 'https://huggingface.co/ggerganov/whisper.cpp/tree/main (ggml-large-v3-turbo.bin into tools\whisper-models)'
  try {
    Info 'this is a large download and can take a while'
    $tmp = Download $ModelUrl 'ggml-large-v3-turbo.bin'
    if ((Get-Item -LiteralPath $tmp).Length -lt 1GB) { throw 'downloaded model is too small (incomplete download?)' }
    Place $tmp $ModelPath
    if (-not (Test-Path -LiteralPath $ModelPath)) { throw 'model missing after download' }
    Ok 'tools\whisper-models\ggml-large-v3-turbo.bin'
  } catch { Fail 'whisper model' $manual $_.Exception.Message }
}

# --- 5. yt-dlp -------------------------------------------------------------------------------
Step 'yt-dlp'
$YtPath = Join-Path $Tools 'yt-dlp\yt-dlp.exe'
if (Test-Path -LiteralPath $YtPath) {
  Skip 'tools\yt-dlp\yt-dlp.exe'
} elseif ($DryRun) {
  Would "download yt-dlp.exe from the latest github.com/yt-dlp/yt-dlp release (fallback $YtDlpFallbackUrl) -> tools\yt-dlp\yt-dlp.exe"
} else {
  $manual = 'https://github.com/yt-dlp/yt-dlp/releases/latest (yt-dlp.exe into tools\yt-dlp)'
  try {
    $url = $null
    $rel = Get-GitHubRelease 'yt-dlp/yt-dlp'
    if ($rel) {
      $asset = $rel.assets | Where-Object { $_.name -eq 'yt-dlp.exe' } | Select-Object -First 1
      if ($asset) { $url = $asset.browser_download_url }
    }
    if (-not $url) { $url = $YtDlpFallbackUrl }
    $tmp = Download $url 'yt-dlp.exe'
    Place $tmp $YtPath
    if (-not (Test-Path -LiteralPath $YtPath)) { throw 'yt-dlp.exe missing after download' }
    Ok 'tools\yt-dlp\yt-dlp.exe'
  } catch { Fail 'yt-dlp' $manual $_.Exception.Message }
}

# --- 6. face model ---------------------------------------------------------------------------
Step 'Face model (UltraFace RFB-320)'
$FacePath = Join-Path $Tools 'models\ultraface-rfb-320.onnx'
if (Test-Path -LiteralPath $FacePath) {
  Skip 'tools\models\ultraface-rfb-320.onnx'
} elseif ($DryRun) {
  Would "download $($FaceModelUrls[0]) -> tools\models\ultraface-rfb-320.onnx"
} else {
  $manual = 'https://github.com/onnx/models (UltraFace version-RFB-320.onnx, save as tools\models\ultraface-rfb-320.onnx)'
  $done = $false
  $lastErr = ''
  foreach ($u in $FaceModelUrls) {
    try {
      $tmp = Download $u 'ultraface.onnx'
      # A git-LFS pointer file is ~130 bytes; the real model is ~1.2 MB.
      if ((Get-Item -LiteralPath $tmp).Length -lt 100KB) { throw 'got a placeholder instead of the model' }
      Place $tmp $FacePath
      if (Test-Path -LiteralPath $FacePath) { $done = $true; break }
    } catch { $lastErr = $_.Exception.Message }
  }
  if ($done) { Ok 'tools\models\ultraface-rfb-320.onnx' } else { Fail 'face model' $manual $lastErr }
}

# --- 7. tessdata (football only) -------------------------------------------------------------
Step 'Tesseract eng.traineddata (football profile only)'
$TessPath = Join-Path $Tools 'tessdata\eng.traineddata'
if (Test-Path -LiteralPath $TessPath) {
  Skip 'tools\tessdata\eng.traineddata'
} elseif (-not $Football) {
  Info 'not needed (add -Football to download it)'
} elseif ($DryRun) {
  Would "download $TessdataUrl -> tools\tessdata\eng.traineddata"
} else {
  $manual = 'https://github.com/tesseract-ocr/tessdata_fast (eng.traineddata into tools\tessdata)'
  try {
    $tmp = Download $TessdataUrl 'eng.traineddata'
    Place $tmp $TessPath
    if (-not (Test-Path -LiteralPath $TessPath)) { throw 'eng.traineddata missing after download' }
    Ok 'tools\tessdata\eng.traineddata'
  } catch { Fail 'tessdata' $manual $_.Exception.Message }
}

# --- 8. npm install --------------------------------------------------------------------------
Step 'npm packages'
$NodeExe = $null
$NpmCmd = $null
if ($UsePortableNode -and (Test-Path -LiteralPath $PortableNode)) {
  $NodeExe = $PortableNode
  $NpmCmd = Join-Path $Tools 'node\npm.cmd'
  $env:Path = (Join-Path $Tools 'node') + ';' + $env:Path   # this process (and npm's children) only
} elseif ($SystemNode) {
  $NodeExe = $SystemNode
  $c = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($c) { $NpmCmd = $c.Source }
}
$TsxCli = Join-Path $Root 'node_modules\tsx\dist\cli.mjs'
$Installed = (Test-Path -LiteralPath $TsxCli) -and (Test-Path -LiteralPath (Join-Path $Root 'node_modules\.package-lock.json'))
if ($Installed -and -not $UpdatePackages) {
  Skip 'node_modules (use -UpdatePackages to reinstall after updating the code)'
} elseif ($DryRun) {
  $shown = $NpmCmd
  if (-not $shown) { $shown = 'tools\node\npm.cmd' }
  Would "run: $shown install   (in $Root)"
} elseif (-not $NpmCmd) {
  Fail 'npm install' 'https://nodejs.org/en/download' 'no Node.js/npm available (step 1 failed)'
} else {
  try {
    Info "running npm install (this can take a few minutes)"
    & $NpmCmd install --no-fund --no-audit
    if ($LASTEXITCODE -ne 0) { throw "npm install exited with code $LASTEXITCODE" }
    if (-not (Test-Path -LiteralPath $TsxCli)) { throw 'node_modules\tsx missing after npm install' }
    Ok 'node_modules'
  } catch { Fail 'npm install' 'run "npm install" in the clipper folder and read the error' $_.Exception.Message }
}

# --- 9. .env and videos\ ---------------------------------------------------------------------
Step '.env and videos folder'
$EnvPath = Join-Path $Root '.env'
$EnvExample = Join-Path $Root '.env.example'
if (Test-Path -LiteralPath $EnvPath) {
  Skip '.env'
} elseif (-not (Test-Path -LiteralPath $EnvExample)) {
  Info '.env.example not found; no .env created'
} elseif ($DryRun) {
  Would 'copy .env.example -> .env'
} else {
  Copy-Item -LiteralPath $EnvExample -Destination $EnvPath
  Ok '.env created from .env.example (all keys optional; edit it to enable uploads / stock B-roll)'
}
$VideosDir = Join-Path $Root 'videos'
if (Test-Path -LiteralPath $VideosDir) {
  Skip 'videos\'
} elseif ($DryRun) {
  Would 'create videos\'
} else {
  Ensure-Dir $VideosDir
  Ok 'videos\ created'
}

if ((Test-Path -LiteralPath $TmpDir) -and -not $DryRun) {
  Remove-Item -LiteralPath $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

# --- 10. doctor ------------------------------------------------------------------------------
Step 'clipper doctor'
if ($DryRun) {
  Would 'run: node node_modules\tsx\dist\cli.mjs src\cli.ts doctor'
} elseif ($NodeExe -and (Test-Path -LiteralPath $TsxCli)) {
  & $NodeExe $TsxCli 'src/cli.ts' doctor
  if ($LASTEXITCODE -ne 0) { Fail 'clipper doctor reported a problem (see above)' 'INSTALL.md' "exit code $LASTEXITCODE" }
} else {
  Fail 'clipper doctor' 'INSTALL.md' 'Node.js or node_modules missing'
}

# --- summary ---------------------------------------------------------------------------------
Write-Host ''
if ($script:Failures.Count -gt 0) {
  Write-Host "Setup finished with $($script:Failures.Count) problem(s):" -ForegroundColor Red
  foreach ($f in $script:Failures) { Write-Host "  - $f" -ForegroundColor Red }
  Write-Host 'Fix these (or re-run setup.bat), then double-click start.bat.' -ForegroundColor Yellow
  exit 1
}
if ($DryRun) {
  Write-Host 'Dry run complete. Run setup.bat without -DryRun to do it for real.' -ForegroundColor Yellow
} else {
  Write-Host 'Setup complete.' -ForegroundColor Green
  Write-Host 'Next step: double-click start.bat to open clipper in your browser.' -ForegroundColor Green
}
exit 0
