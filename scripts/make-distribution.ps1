# Builds RRE-Tally-Distribution.zip (installer, portable program, guides) on the Desktop or in -OutDir.
# First: scripts\build-python.ps1, and the speech model in models\Xenova\whisper-small.
param([string]$OutDir = [Environment]::GetFolderPath('Desktop'))
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
Set-Location $root
foreach ($need in 'build-python\python.exe', 'models\Xenova\whisper-small\onnx') { if (-not (Test-Path $need)) { throw "Missing $need" } }
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$work = Join-Path $env:TEMP 'rre-dist'
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
cmd /c "npx electron-builder --win nsis portable --x64 -c.directories.output=`"$work\build`" -c.nsis.artifactName=`"RRE Entries Setup `${version}.`${ext}`" -c.portable.artifactName=`"RRE Entries `${version}.`${ext}`""
if ($LASTEXITCODE -ne 0) { throw 'electron-builder failed' }
$stage = Join-Path $work 'RRE-Tally'
New-Item -ItemType Directory "$stage\Installer", "$stage\Portable", "$stage\Documentation" | Out-Null
Copy-Item "$work\build\RRE Entries Setup $version.exe" "$stage\Installer"
Copy-Item "$work\build\RRE Entries $version.exe" "$stage\Portable"
Copy-Item docs\distribution\README.txt $stage
Get-ChildItem docs\distribution -File | Where-Object Name -ne 'README.txt' | Copy-Item -Destination "$stage\Documentation"
$lines = @("RRE Entries $version", "Built $(Get-Date -Format yyyy-MM-dd)", "Source commit $(git rev-parse --short HEAD)", '', 'SHA-256')
foreach ($f in Get-ChildItem $stage -Recurse -Filter *.exe) { $lines += "$((Get-FileHash $f.FullName).Hash)  $($f.Name)" }
Set-Content "$stage\VERSION.txt" $lines -Encoding utf8
$zip = Join-Path $OutDir 'RRE-Tally-Distribution.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [IO.Compression.CompressionLevel]::Fastest, $true)
"Created $zip ($([math]::Round((Get-Item $zip).Length / 1MB)) MB)"
