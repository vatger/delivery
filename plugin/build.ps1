# Builds the plugin (Win32, MSVC 2019 Build Tools, bundled CMake). Needs the EuroScope SDK in ../docs.
#   .\plugin\build.ps1          compile check into %TEMP%\delivery-plugin-check (safe while ES has the DLL loaded)
#   .\plugin\build.ps1 -Real    real DLL into plugin\build\Release – only with the plugin unloaded in ES
param([switch]$Real)
$ErrorActionPreference = 'Stop'

$cmake = 'C:\Program Files (x86)\Microsoft Visual Studio\2019\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
if (-not (Test-Path $cmake)) { $cmake = 'cmake' }
$out = if ($Real) { Join-Path $PSScriptRoot 'build' } else { Join-Path $env:TEMP 'delivery-plugin-check' }

& $cmake -G 'Visual Studio 16 2019' -A Win32 -S $PSScriptRoot -B $out | Out-Null
if ($LASTEXITCODE) { exit $LASTEXITCODE }
& $cmake --build $out --config Release
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Write-Host "OK: $out\Release\DeliveryPlugin.dll"
