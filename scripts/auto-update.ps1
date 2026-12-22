param(
  [string]$InstallDir = 'C:\rre',
  [string]$Branch = 'main'
)

$ErrorActionPreference = 'Stop'
$AppDir = Join-Path $InstallDir 'RRE-Product'
$LogDir = Join-Path $InstallDir 'logs'
$LogFile = Join-Path $LogDir 'autoupdate.log'
if (-not (Test-Path (Join-Path $AppDir '.git'))) { exit 0 }

$GitExe = (Get-Command git -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)
if (-not $GitExe) { $GitExe = 'C:\Program Files\Git\cmd\git.exe' }
$NpmCmd = (Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)
if (-not $NpmCmd) { $NpmCmd = 'C:\Program Files\nodejs\npm.cmd' }

function Log([string]$Msg) {
  if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
  $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  Add-Content -Path $LogFile -Value "[$ts] $Msg"
}

Push-Location $AppDir
try {
  $authStamp = Join-Path $LogDir '.rre-auth-off-20261222'
  $envFilePre = Join-Path $AppDir '.env'
  if (-not (Test-Path $authStamp)) {
    if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
    if ((Test-Path $envFilePre) -and ((Get-Content $envFilePre -Raw) -match '(?m)^RRE_ENFORCE_AUTH=1\b')) {
      $updatedEnv = (Get-Content $envFilePre -Raw) -replace '(?m)^RRE_ENFORCE_AUTH=1\b', 'RRE_ENFORCE_AUTH=0'
      Set-Content -Path $envFilePre -Value $updatedEnv -NoNewline -Encoding ascii
      Log 'Disabled login screen in .env (RRE_ENFORCE_AUTH=0)'
      if (Get-ScheduledTask -TaskName 'RRE-Server' -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName 'RRE-Server' -ErrorAction SilentlyContinue
      }
      Get-Process -Name node -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
      for ($i = 0; $i -lt 20; $i++) {
        if (-not (Get-Process -Name node -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 500
      }
      if (Get-ScheduledTask -TaskName 'RRE-Server' -ErrorAction SilentlyContinue) {
        Start-ScheduledTask -TaskName 'RRE-Server'
      }
    }
    Set-Content -Path $authStamp -Value 'done' -Encoding ascii
  }

  & $GitExe -c safe.directory=* fetch origin $Branch --quiet
  if ($LASTEXITCODE -ne 0) {
    Log "WARN: git fetch failed ($LASTEXITCODE)"
    exit 0
  }
  $localSha = (& $GitExe -c safe.directory=* rev-parse HEAD).Trim()
  $remoteSha = (& $GitExe -c safe.directory=* rev-parse "origin/$Branch").Trim()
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

  & $GitExe -c safe.directory=* pull --ff-only origin $Branch
  if ($LASTEXITCODE -ne 0) { throw "git pull failed ($LASTEXITCODE)" }

  $lockHash = (Get-FileHash (Join-Path $AppDir 'package-lock.json') -Algorithm SHA256).Hash
  $stampFile = Join-Path $AppDir 'node_modules\.rre-lock-hash'
  $sqliteBin = Join-Path $AppDir 'node_modules\sqlite3\build\Release\node_sqlite3.node'
  $needInstall = (-not (Test-Path $sqliteBin)) -or (-not (Test-Path $stampFile)) -or ((Get-Content $stampFile -Raw).Trim() -ne $lockHash)
  if ($needInstall) {
    Log 'package-lock changed or sqlite missing; running npm ci --omit=dev'
    & $NpmCmd ci --omit=dev
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }
    Set-Content -Path $stampFile -Value $lockHash -Encoding ascii
  }

  $envFile = Join-Path $AppDir '.env'
  if ((Test-Path $envFile) -and ((Get-Content $envFile -Raw) -match '(?m)^RRE_DB=postgres\b')) {
    Log 'Running PostgreSQL migrations'
    & $NpmCmd run db:migrate
    if ($LASTEXITCODE -ne 0) { throw "db:migrate failed ($LASTEXITCODE)" }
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
