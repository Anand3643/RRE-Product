# Makes build-python/ : a private Python (python.org "embeddable" package) with the inventory module's libraries, shipped inside the
# installed / portable app as resources/python. Run before "npm run build:win". Needs internet and a local Python 3.12 with pip.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$out = Join-Path $root 'build-python'
$ver = '3.12.10'
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
$zip = Join-Path $env:TEMP "python-$ver-embed-amd64.zip"
Invoke-WebRequest "https://www.python.org/ftp/python/$ver/python-$ver-embed-amd64.zip" -OutFile $zip -UseBasicParsing
Expand-Archive $zip -DestinationPath $out
# "..\app.asar.unpacked\inventory-app\backend" : the embeddable Python only searches the paths listed here
Set-Content (Join-Path $out 'python312._pth') "python312.zip`r`n.`r`nLib\site-packages`r`n..\app.asar.unpacked\inventory-app\backend`r`nimport site" -Encoding ascii
$req = Get-Content (Join-Path $root 'inventory-app\backend\requirements.txt') | Where-Object { $_ -and $_ -notmatch '^pytest' }
$tmp = Join-Path $env:TEMP 'rre-requirements.txt'
Set-Content $tmp $req -Encoding ascii
python -m pip install --quiet --disable-pip-version-check --only-binary=:all: --target (Join-Path $out 'Lib\site-packages') -r $tmp
if ($LASTEXITCODE -ne 0) { throw 'pip failed' }
& (Join-Path $out 'python.exe') -c "import fastapi, sqlalchemy, uvicorn, jwt, bcrypt; print('bundled Python ready')"
if ($LASTEXITCODE -ne 0) { throw 'the bundled Python cannot import its libraries' }
