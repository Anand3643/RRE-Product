# Builds RRE-Tally-Portable.zip (extract and run "RRE Tally.exe") on the Desktop or in -OutDir.
# First: scripts\build-python.ps1, and the speech model in models\Xenova\whisper-small.
param([string]$OutDir = [Environment]::GetFolderPath('Desktop'))
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
Set-Location $root
foreach ($need in 'build-python\python.exe', 'models\Xenova\whisper-small\onnx') { if (-not (Test-Path $need)) { throw "Missing $need" } }
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$work = Join-Path $env:TEMP 'rre-portable'
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
cmd /c "npx electron-builder --win dir --x64 -c.directories.output=`"$work\build`" -c.win.executableName=`"RRE Tally`""
if ($LASTEXITCODE -ne 0) { throw 'electron-builder failed' }
$stage = Join-Path $work 'RRE Tally'
Move-Item "$work\build\win-unpacked" $stage
if (-not (Test-Path "$stage\RRE Tally.exe")) { throw 'RRE Tally.exe was not built' }
Set-Content "$stage\portable.flag" 'This folder is the extract-and-run copy of RRE Tally.' -Encoding ascii
Copy-Item 'docs\portable\*.txt' $stage
# Microsoft Visual C++ runtime beside the program: voice recognition needs it, and not every computer has it
foreach ($dll in 'msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll') { Copy-Item (Join-Path $env:SystemRoot "System32\$dll") $stage }
Set-Content "$stage\VERSION.txt" @("RRE Tally $version", "Built $(Get-Date -Format yyyy-MM-dd)", "Source commit $(git rev-parse --short HEAD)", "SHA-256 of RRE Tally.exe: $((Get-FileHash "$stage\RRE Tally.exe").Hash)") -Encoding utf8
$zip = Join-Path $OutDir 'RRE-Tally-Portable.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [IO.Compression.CompressionLevel]::Optimal, $true)
"Created $zip ($([math]::Round((Get-Item $zip).Length / 1MB)) MB)"
