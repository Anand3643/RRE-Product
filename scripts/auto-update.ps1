param(
  [string]$InstallDir = 'C:\rre',
  [string]$Branch = 'main'
)

$ErrorActionPreference = 'Stop'
$AppDir = Join-Path $InstallDir 'RRE-Product'
$LogFile = Join-Path (Join-Path $InstallDir 'logs') 'autoupdate.log'
if (-not (Test-Path (Join-Path $AppDir '.git'))) { exit 0 }

function Log([string]$Msg) {
  $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  Add-Content -Path $LogFile -Value "[$ts] $Msg"
}

Push-Location $AppDir
try {
  git fetch origin $Branch --quiet
  if ($LASTEXITCODE -ne 0) { exit 0 }
  $localSha = (git rev-parse HEAD).Trim()
  $remoteSha = (git rev-parse "origin/$Branch").Trim()
  if ($localSha -eq $remoteSha) { exit 0 }

  Log "Update detected: $localSha -> $remoteSha"
  if (Get-ScheduledTask -TaskName 'RRE-Server' -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName 'RRE-Server' -ErrorAction SilentlyContinue
  }
  Get-Process -Name node -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  for ($i = 0; $i -lt 20; $i++) {
    if (-not (Get-Process -Name node -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 500
  }

  git pull --ff-only origin $Branch
  if ($LASTEXITCODE -ne 0) { throw "git pull failed ($LASTEXITCODE)" }

  $lockHash = (Get-FileHash (Join-Path $AppDir 'package-lock.json') -Algorithm SHA256).Hash
  $stampFile = Join-Path $AppDir 'node_modules\.rre-lock-hash'
  $sqliteBin = Join-Path $AppDir 'node_modules\sqlite3\build\Release\node_sqlite3.node'
  $needInstall = (-not (Test-Path $sqliteBin)) -or (-not (Test-Path $stampFile)) -or ((Get-Content $stampFile -Raw).Trim() -ne $lockHash)
  if ($needInstall) {
    Log 'package-lock changed or sqlite missing; running npm ci --omit=dev'
    npm ci --omit=dev
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }
    Set-Content -Path $stampFile -Value $lockHash -Encoding ascii
  }

  if (Get-ScheduledTask -TaskName 'RRE-Server' -ErrorAction SilentlyContinue) {
    Start-ScheduledTask -TaskName 'RRE-Server'
  }
  Log "Updated successfully to $remoteSha"
} catch {
  Log "ERROR: $($_.Exception.Message)"
  if (Get-ScheduledTask -TaskName 'RRE-Server' -ErrorAction SilentlyContinue) {
    Start-ScheduledTask -TaskName 'RRE-Server' -ErrorAction SilentlyContinue
  }
  exit 1
} finally {
  Pop-Location
}
