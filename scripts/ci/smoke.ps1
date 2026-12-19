# Installs the built demo on a CLEAN machine (the CI runner) and checks: fresh data, create a company, data survives a restart,
# an expired trial blocks access and keeps the data. It refuses to run where demo data already exists, so it never touches real books.
param([Parameter(Mandatory = $true)][string]$Installer)
$ErrorActionPreference = 'Stop'
$data = "$env:APPDATA\RRETallyTrialDemo"; $local = "$env:LOCALAPPDATA\RRETallyTrialDemo"
if ((Test-Path $data) -or (Test-Path $local)) { throw 'Demo data already exists on this computer: run this only on a clean machine.' }
$p = Start-Process $Installer -ArgumentList '/S' -PassThru -Wait; if ($p.ExitCode -ne 0) { throw "installer exit $($p.ExitCode)" }
$exe = "$env:LOCALAPPDATA\Programs\RRE Tally Trial Demo\RRE Tally Trial Demo.exe"
if (-not (Test-Path $exe)) { throw 'not installed' }
$base = 'http://127.0.0.1:4000'
function Start-Demo { $script:app = Start-Process $exe -PassThru; foreach ($i in 1..90) { try { Invoke-RestMethod "$base/api/demo/status" -TimeoutSec 2 | Out-Null; return } catch { Start-Sleep 1 } }; throw 'the application did not start' }
function Stop-Demo { & taskkill /PID $script:app.Id /T /F | Out-Null; Start-Sleep 3 }

Start-Demo
$s = (Invoke-RestMethod "$base/api/demo/status").data
if ($s.state -ne 'active' -or $s.minutes -ne 2880) { throw "unexpected trial state: $($s | ConvertTo-Json -Compress)" }
$c = (Invoke-RestMethod "$base/api/companies").data.companies
if (@($c).Count -ne 1 -or $c[0].name -ne 'My Company') { throw "not a fresh install: $($c | ConvertTo-Json -Compress)" }
if (@((Invoke-RestMethod "$base/api/vouchers").data).Count -ne 0) { throw 'a fresh install has vouchers' }
Invoke-RestMethod "$base/api/companies" -Method Post -ContentType 'application/json' -Body '{"name":"Smoke Test Traders"}' | Out-Null
Stop-Demo; Start-Demo
if (-not ((Invoke-RestMethod "$base/api/companies").data.companies | Where-Object name -eq 'Smoke Test Traders')) { throw 'the company was lost on restart' }
Stop-Demo

# expire the trial (test machine only): rewrite the local state as if it started 49 hours ago
node -e "const fs=require('fs'),c=require('crypto');const [a,b]=process.argv.slice(1);const n=Date.now();const s={start:n-49*36e5,expiry:n-36e5,paid:false,key:'',seen:n};s.sig=c.createHmac('sha256','rre-tally-trial-state-v2').update([s.start,s.expiry,0,'',s.seen].join('|')).digest('hex');for(const f of [a,b])fs.writeFileSync(f,JSON.stringify(s))" "$local\trial-state.json" "$data\trial-state.copy.json"
Start-Demo
try { Invoke-RestMethod "$base/api/companies" | Out-Null; throw 'NOT BLOCKED' } catch { if ($_.Exception.Response.StatusCode.value__ -ne 403) { throw "expired trial not blocked: $_" } }
Stop-Demo
if (-not (Get-Content "$data\data\companies.json" -Raw).Contains('Smoke Test Traders')) { throw 'data was lost after expiry' }
'smoke test OK'
