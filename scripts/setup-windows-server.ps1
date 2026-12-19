<#
.SYNOPSIS
  One-click setup for RRE Entries Website on AWS Windows Server EC2 (or any Windows Server).
.DESCRIPTION
  Installs Git, Node.js 24, and Caddy (plus verifies Edge/Chrome for PDF export),
  clones/updates RRE-Product, writes .env, opens Windows Firewall ports 80/443,
  and registers persistent Windows background tasks (RRE-Server + RRE-Caddy).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\setup-windows-server.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\setup-windows-server.ps1 -Domain app.yourdomain.com
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\setup-windows-server.ps1 -Domain app.yourdomain.com -DatabaseMode postgres -DatabaseUrl "postgres://..." -PgCaFile "C:\rre\ap-south-1-bundle.pem"
#>
param(
  [string]$InstallDir = 'C:\rre',
  [string]$RepoUrl = 'https://github.com/Anand3643/RRE-Product.git',
  [string]$Branch = 'main',
  [string]$Domain = '',
  [int]$Port = 4000,
  [ValidateSet('sqlite', 'postgres')]
  [string]$DatabaseMode = 'sqlite',
  [string]$DatabaseUrl = '',
  [string]$PgCaFile = '',
  [switch]$AllowVercel,
  [switch]$NoAutoUpdate
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script in PowerShell as Administrator.'
}

function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}

function Has-Command([string]$Name) {
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Ensure-Dir([string]$Path) {
  if (-not (Test-Path $Path)) { New-Item -ItemType Directory -Path $Path -Force | Out-Null }
}

$BinDir = Join-Path $InstallDir 'bin'
$LogDir = Join-Path $InstallDir 'logs'
$AppDir = Join-Path $InstallDir 'RRE-Product'
Ensure-Dir $InstallDir
Ensure-Dir $BinDir
Ensure-Dir $LogDir

Write-Host "`n=== 1. Checking Git ===" -ForegroundColor Cyan
if (-not (Has-Command 'git')) {
  if (Has-Command 'winget') {
    winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements
  }
  Refresh-Path
  if (-not (Has-Command 'git')) {
    $rel = Invoke-RestMethod 'https://api.github.com/repos/git-for-windows/git/releases/latest' -Headers @{ 'User-Agent' = 'rre-setup' }
    $asset = $rel.assets | Where-Object { $_.name -match '^Git-.*-64-bit\.exe$' } | Select-Object -First 1
    if (-not $asset) { throw 'Could not find Git for Windows installer.' }
    $exe = Join-Path $env:TEMP $asset.name
    Invoke-WebRequest $asset.browser_download_url -OutFile $exe -UseBasicParsing
    Start-Process -FilePath $exe -ArgumentList '/VERYSILENT /NORESTART /NOCANCEL /SP-' -Wait
    Remove-Item $exe -Force -ErrorAction SilentlyContinue
  }
  Refresh-Path
}
if (-not (Has-Command 'git')) { throw 'Git installation failed. Install Git and re-run.' }
Write-Host "Git: $(git --version)"

Write-Host "`n=== 2. Checking Node.js 24 ===" -ForegroundColor Cyan
$needNode = $true
if (Has-Command 'node') {
  $ver = (node -v).TrimStart('v')
  $maj = [int]($ver.Split('.')[0])
  if ($maj -ge 22) { $needNode = $false; Write-Host "Node.js: v$ver (OK)" }
}
if ($needNode) {
  if (Has-Command 'winget') {
    winget install --id OpenJS.NodeJS.24 -e --accept-package-agreements --accept-source-agreements
    Refresh-Path
  }
  if (-not (Has-Command 'node')) {
    $sums = (Invoke-WebRequest 'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt' -UseBasicParsing).Content
    $m = [regex]::Match($sums, '(node-v24\.\d+\.\d+-x64\.msi)')
    if (-not $m.Success) { throw 'Could not resolve Node.js v24 MSI URL.' }
    $msiName = $m.Groups[1].Value
    $msi = Join-Path $env:TEMP $msiName
    Invoke-WebRequest "https://nodejs.org/dist/latest-v24.x/$msiName" -OutFile $msi -UseBasicParsing
    Start-Process -FilePath 'msiexec.exe' -ArgumentList "/i `"$msi`" /qn /norestart" -Wait
    Remove-Item $msi -Force -ErrorAction SilentlyContinue
    Refresh-Path
  }
}
$NodeExe = (Get-Command node -ErrorAction Stop).Source
Write-Host "Using Node: $NodeExe ($(& $NodeExe -v))"

Write-Host "`n=== 3. Checking Caddy (HTTP/HTTPS Reverse Proxy) ===" -ForegroundColor Cyan
$CaddyExe = Join-Path $BinDir 'caddy.exe'
if (-not (Test-Path $CaddyExe)) {
  if (Has-Command 'caddy') {
    $CaddyExe = (Get-Command caddy).Source
  } else {
    $crel = Invoke-RestMethod 'https://api.github.com/repos/caddyserver/caddy/releases/latest' -Headers @{ 'User-Agent' = 'rre-setup' }
    $casset = $crel.assets | Where-Object { $_.name -match 'windows_amd64\.zip$' } | Select-Object -First 1
    if (-not $casset) { throw 'Could not find Caddy Windows amd64 release asset.' }
    $czip = Join-Path $env:TEMP $casset.name
    $cext = Join-Path $env:TEMP 'caddy-extract'
    if (Test-Path $cext) { Remove-Item $cext -Recurse -Force }
    Invoke-WebRequest $casset.browser_download_url -OutFile $czip -UseBasicParsing
    Expand-Archive $czip -DestinationPath $cext -Force
    Copy-Item (Join-Path $cext 'caddy.exe') $CaddyExe -Force
    Remove-Item $czip, $cext -Recurse -Force -ErrorAction SilentlyContinue
  }
}
Write-Host "Caddy: $CaddyExe"

Write-Host "`n=== 4. Checking Chrome / Edge for PDF Export ===" -ForegroundColor Cyan
$BrowserPaths = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
)
$ChromeExe = $BrowserPaths | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $ChromeExe -and (Has-Command 'winget')) {
  winget install --id Microsoft.Edge -e --accept-package-agreements --accept-source-agreements
  $ChromeExe = $BrowserPaths | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
if ($ChromeExe) { Write-Host "PDF Browser: $ChromeExe" }
else { Write-Warning 'Chrome/Edge not found. Direct PDF exports will fall back to browser print until Chrome or Edge is installed.' }

Write-Host "`n=== 5. Cloning / Updating RRE-Product ===" -ForegroundColor Cyan
if (Test-Path (Join-Path $AppDir '.git')) {
  Push-Location $AppDir
  git fetch origin $Branch
  git checkout $Branch
  git pull --ff-only origin $Branch
  Pop-Location
} else {
  git clone --branch $Branch $RepoUrl $AppDir
}

Push-Location $AppDir
try {
  # Stop running services/processes locking node_modules (.node binaries) before updating packages
  foreach ($t in @('RRE-Server', 'RRE-Caddy')) {
    if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) {
      Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
    }
  }
  Get-Process -Name node, caddy -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  for ($i = 0; $i -lt 20; $i++) {
    if (-not (Get-Process -Name node, caddy -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 500
  }

  $lockHash = (Get-FileHash (Join-Path $AppDir 'package-lock.json') -Algorithm SHA256).Hash
  $stampFile = Join-Path $AppDir 'node_modules\.rre-lock-hash'
  $sqliteBin = Join-Path $AppDir 'node_modules\sqlite3\build\Release\node_sqlite3.node'
  $needInstall = (-not (Test-Path $sqliteBin)) -or (-not (Test-Path $stampFile)) -or ((Get-Content $stampFile -Raw).Trim() -ne $lockHash)
  if ($needInstall) {
    npm ci --omit=dev
    if ($LASTEXITCODE -ne 0) { throw "npm ci failed ($LASTEXITCODE)" }
    Set-Content -Path $stampFile -Value $lockHash -Encoding ascii
  } else {
    Write-Host 'Dependencies up to date (skipping npm ci).'
  }

  Write-Host "`n=== 6. Configuring .env ===" -ForegroundColor Cyan
  $EnvFile = Join-Path $AppDir '.env'
  $SessionSecret = ''
  $HadVercel = $false
  if (Test-Path $EnvFile) {
    $existing = Get-Content $EnvFile -Raw
    $sm = [regex]::Match($existing, '(?m)^SESSION_SECRET=([0-9a-fA-F]{32,})')
    if ($sm.Success) { $SessionSecret = $sm.Groups[1].Value }
    if ($existing -match '(?m)^RRE_ALLOW_VERCEL=1') { $HadVercel = $true }
  }
  if (-not $SessionSecret) {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $SessionSecret = ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
  }

  $PublicIp = ''
  try { $PublicIp = (Invoke-RestMethod 'http://checkip.amazonaws.com' -TimeoutSec 4).Trim() } catch {}
  $SiteAddress = if ($Domain) { $Domain.Trim() } else { ':80' }
  $PublicUrl = if ($Domain) { "https://$($Domain.Trim())" } elseif ($PublicIp) { "http://$PublicIp" } else { "http://127.0.0.1:$Port" }

  if ($DatabaseMode -eq 'postgres' -and -not $DatabaseUrl) {
    throw 'When using -DatabaseMode postgres, pass -DatabaseUrl "postgres://..." (RDS/Supabase or local PostgreSQL).'
  }

  $envLines = @(
    'NODE_ENV=production',
    'HOST=127.0.0.1',
    "PORT=$Port",
    'RRE_ENFORCE_AUTH=1',
    'RRE_TRUST_PROXY=1',
    "SESSION_SECRET=$SessionSecret",
    "RRE_PUBLIC_URL=$PublicUrl"
  )
  if ($ChromeExe) { $envLines += "RRE_CHROME_PATH=$ChromeExe" }
  if ($AllowVercel -or $HadVercel) { $envLines += 'RRE_ALLOW_VERCEL=1' }
  if ($DatabaseMode -eq 'postgres') {
    $envLines += 'RRE_DB=postgres'
    $envLines += "DATABASE_URL=$DatabaseUrl"
    if ($PgCaFile) { $envLines += "RRE_PG_CA_FILE=$PgCaFile" }
  }
  Set-Content -Path $EnvFile -Value ($envLines -join "`r`n") -Encoding ascii

  if ($DatabaseMode -eq 'postgres') {
    Write-Host 'Running PostgreSQL migrations...'
    npm run db:migrate
  }

  $CaddyFileWin = Join-Path $AppDir 'Caddyfile.win'
  $caddyCfg = @"
$SiteAddress {
	encode gzip zstd
	reverse_proxy 127.0.0.1:$Port {
		flush_interval -1
	}
}
"@
  Set-Content -Path $CaddyFileWin -Value $caddyCfg -Encoding ascii

  Write-Host "`n=== 7. Opening Windows Firewall (80 & 443) ===" -ForegroundColor Cyan
  if (-not (Get-NetFirewallRule -DisplayName 'RRE-Web-HTTP' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName 'RRE-Web-HTTP' -Direction Inbound -Protocol TCP -LocalPort 80 -Action Allow | Out-Null
  }
  if (-not (Get-NetFirewallRule -DisplayName 'RRE-Web-HTTPS' -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName 'RRE-Web-HTTPS' -Direction Inbound -Protocol TCP -LocalPort 443 -Action Allow | Out-Null
  }

  Write-Host "`n=== 8. Registering Persistent Services (Task Scheduler) ===" -ForegroundColor Cyan
  $ServerLog = Join-Path $LogDir 'server.log'
  $CaddyLog = Join-Path $LogDir 'caddy.log'
  $Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
  $PrincipalSys = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $Trigger = New-ScheduledTaskTrigger -AtStartup

  foreach ($t in @('RRE-Server', 'RRE-Caddy', 'RRE-AutoUpdate')) {
    if (Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue) {
      Stop-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
      Unregister-ScheduledTask -TaskName $t -Confirm:$false
    }
  }

  $AppCmd = "cd /d `"$AppDir`" && `"$NodeExe`" server.js >> `"$ServerLog`" 2>&1"
  $CaddyCmd = "cd /d `"$AppDir`" && `"$CaddyExe`" run --config `"$CaddyFileWin`" >> `"$CaddyLog`" 2>&1"

  Register-ScheduledTask -TaskName 'RRE-Server' -Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c $AppCmd") -Trigger $Trigger -Settings $Settings -Principal $PrincipalSys | Out-Null
  Register-ScheduledTask -TaskName 'RRE-Caddy' -Action (New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c $CaddyCmd") -Trigger $Trigger -Settings $Settings -Principal $PrincipalSys | Out-Null
  if (-not $NoAutoUpdate) {
    $AutoScript = Join-Path $AppDir 'scripts\auto-update.ps1'
    $AutoTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
    $AutoSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName 'RRE-AutoUpdate' -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$AutoScript`" -InstallDir `"$InstallDir`" -Branch `"$Branch`"") -Trigger $AutoTrigger -Settings $AutoSettings -Principal $PrincipalSys | Out-Null
  }

  Start-ScheduledTask -TaskName 'RRE-Server'
  Start-ScheduledTask -TaskName 'RRE-Caddy'

  Write-Host "`nWaiting for http://127.0.0.1:$Port/api/health ..."
  $healthy = $false
  for ($i = 0; $i -lt 30; $i++) {
    try {
      $res = Invoke-RestMethod "http://127.0.0.1:$Port/api/health" -TimeoutSec 2
      if ($res.status -eq 'healthy' -or $res.status -eq 'ok' -or $res.success) { $healthy = $true; break }
    } catch {}
    Start-Sleep -Seconds 1
  }

  Write-Host "`n==============================================" -ForegroundColor Green
  if ($healthy) {
    Write-Host "RRE Website is LIVE!" -ForegroundColor Green
  } else {
    Write-Warning "Server is starting; check $ServerLog if it does not respond shortly."
  }
  Write-Host "Open in browser : $PublicUrl"
  Write-Host "Local health    : http://127.0.0.1:$Port/api/health"
  Write-Host "Logs            : $LogDir"
  Write-Host "Restart tasks   : Restart via Task Scheduler (RRE-Server, RRE-Caddy)"
  Write-Host "==============================================" -ForegroundColor Green
} finally {
  Pop-Location
}
