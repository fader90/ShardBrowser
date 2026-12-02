$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repoRoot

if ($env:OS -ne 'Windows_NT') {
  throw 'Local Windows packaging must run on a Windows host.'
}

foreach ($command in @('node', 'npm.cmd', 'rustc', 'cargo', 'npx.cmd', 'git')) {
  if (-not (Get-Command $command -ErrorAction SilentlyContinue)) {
    throw "Missing required command: $command"
  }
}

$rustTarget = 'x86_64-pc-windows-msvc'
$installedTargets = rustup target list --installed
if ($LASTEXITCODE -ne 0) { throw 'Could not query installed Rust targets.' }
if ($installedTargets -notcontains $rustTarget) {
  rustup target add $rustTarget
  if ($LASTEXITCODE -ne 0) { throw "Could not install Rust target $rustTarget." }
}

npm.cmd ci --prefer-offline --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }

$version = (Get-Content (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json).version
$cargoTargetDir = if ($env:CARGO_TARGET_DIR) {
  [System.IO.Path]::GetFullPath($env:CARGO_TARGET_DIR)
} else {
  Join-Path $repoRoot 'src-tauri/target'
}
$targetDir = Join-Path $cargoTargetDir "$rustTarget/release"
$binary = Join-Path $targetDir 'niuniu.exe'
npx.cmd tauri build --target $rustTarget --no-bundle
if ($LASTEXITCODE -ne 0) { throw 'Tauri Windows x64 build failed.' }
if (-not (Test-Path $binary -PathType Leaf)) { throw "Build output missing: $binary" }

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
if (-not (Test-Path $vswhere)) { throw 'Visual Studio Installer vswhere.exe was not found; install Visual Studio 2022 Build Tools with the C++ workload.' }
$vsRoot = & $vswhere -latest -products '*' -property installationPath
if ($LASTEXITCODE -ne 0 -or -not $vsRoot) { throw 'Could not locate Visual Studio Build Tools.' }
$redistRoot = Join-Path $vsRoot 'VC/Redist/MSVC'
$runtimeDir = Get-ChildItem $redistRoot -Directory -ErrorAction SilentlyContinue |
  Sort-Object Name -Descending |
  ForEach-Object { Join-Path $_.FullName 'x64/Microsoft.VC143.CRT' } |
  Where-Object { Test-Path $_ -PathType Container } |
  Select-Object -First 1
if (-not $runtimeDir) { throw "VC 14.3 x64 runtime files were not found under $redistRoot." }

$outputDir = if ($env:SHARDX_WINDOWS_OUTPUT_DIR) {
  [System.IO.Path]::GetFullPath($env:SHARDX_WINDOWS_OUTPUT_DIR)
} else {
  [System.IO.Path]::GetFullPath((Join-Path $repoRoot "../artifacts/current/packages/windows/$version"))
}
New-Item -ItemType Directory -Force -Path $outputDir | Out-Null
$stage = Join-Path ([System.IO.Path]::GetTempPath()) ("niuniu-win-local-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null

try {
  $prefix = if ($env:SHARDX_PACKAGE_PREFIX) { $env:SHARDX_PACKAGE_PREFIX } else { 'niuniu' }
  $exeName = "$prefix-$version-windows-x64.exe"
  Copy-Item $binary (Join-Path $stage $exeName)
  Get-ChildItem $runtimeDir -File | Where-Object { $_.Extension -in @('.dll', '.manifest') } |
    Copy-Item -Destination $stage

  $runtimeDlls = Get-ChildItem $stage -File | Where-Object { $_.Extension -in @('.dll', '.manifest') }
  if (-not ($runtimeDlls.Name -contains 'msvcp140.dll') -or -not ($runtimeDlls.Name -contains 'vcruntime140.dll')) {
    throw 'The selected Visual C++ runtime does not include msvcp140.dll and vcruntime140.dll.'
  }
  $webViewLoader = Join-Path $targetDir 'WebView2Loader.dll'
  if (-not (Test-Path $webViewLoader)) {
    $crateRoot = Join-Path $env:USERPROFILE '.cargo/registry/src'
    $loader = Get-ChildItem $crateRoot -Recurse -File -Filter WebView2Loader.dll |
      Where-Object { $_.FullName -match '[\\/]webview2-com-sys-[^\\/]+[\\/]x64[\\/]WebView2Loader\.dll$' } |
      Sort-Object FullName -Descending | Select-Object -First 1
    if (-not $loader) { throw 'WebView2Loader.dll was not found in the build output or Cargo registry.' }
    $webViewLoader = $loader.FullName
  }
  Copy-Item $webViewLoader (Join-Path $stage 'WebView2Loader.dll')
  $loaderBytes = [System.IO.File]::ReadAllBytes((Join-Path $stage 'WebView2Loader.dll'))
  if ($loaderBytes.Length -lt 256 -or $loaderBytes[0] -ne 0x4D -or $loaderBytes[1] -ne 0x5A) {
    throw 'WebView2Loader.dll is not a valid PE image.'
  }
  $peOffset = [BitConverter]::ToInt32($loaderBytes, 0x3C)
  if ($peOffset -lt 0 -or $peOffset + 6 -gt $loaderBytes.Length -or
      $loaderBytes[$peOffset] -ne 0x50 -or $loaderBytes[$peOffset + 1] -ne 0x45 -or
      [BitConverter]::ToUInt16($loaderBytes, $peOffset + 4) -ne 0x8664) {
    throw 'WebView2Loader.dll is not an x64 PE image.'
  }

  $provenance = Join-Path $stage 'BUILD-PROVENANCE.json'
  $env:NIUNIU_VC_RUNTIME_DIR = $runtimeDir
  node scripts/build-provenance.mjs (Join-Path $stage $exeName) $provenance
  if ($LASTEXITCODE -ne 0) { throw 'Could not generate Windows build provenance.' }
  Remove-Item Env:NIUNIU_VC_RUNTIME_DIR
  if ($env:SHARDX_NATIVE_ENGINE_LOCK) {
    node scripts/bundle-native-engine.mjs $env:SHARDX_NATIVE_ENGINE_LOCK $stage
    if ($LASTEXITCODE -ne 0) { throw 'Could not bundle the locked Windows browser engine.' }
  }

  $checksumLines = Get-ChildItem $stage -Recurse -File |
    Where-Object { $_.Name -ne 'SHA256SUMS.txt' } |
    Sort-Object Name |
    ForEach-Object { "$( (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() )  $($_.FullName.Substring($stage.Length + 1).Replace('\', '/'))" }
  Set-Content -Path (Join-Path $stage 'SHA256SUMS.txt') -Value $checksumLines -Encoding ascii

  $zipName = "$prefix-$version-windows-x64.zip"
  $zipPath = Join-Path $stage $zipName
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zipPath -CompressionLevel Fastest
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
  try {
    $entryNames = @($archive.Entries | ForEach-Object FullName)
    foreach ($required in @($exeName, 'msvcp140.dll', 'vcruntime140.dll', 'WebView2Loader.dll', 'SHA256SUMS.txt', 'BUILD-PROVENANCE.json')) {
      if ($entryNames -notcontains $required) { throw "Package ZIP is missing $required." }
    }
  } finally {
    $archive.Dispose()
  }

  foreach ($file in Get-ChildItem $stage | Where-Object { $_.Name -ne $zipName }) {
    Copy-Item $file.FullName (Join-Path $outputDir $file.Name) -Recurse -Force
  }
  Copy-Item $zipPath (Join-Path $outputDir $zipName) -Force
  Get-FileHash (Join-Path $outputDir $exeName) -Algorithm SHA256 |
    ForEach-Object { "$($_.Hash.ToLowerInvariant())  $exeName" } |
    Set-Content -Path (Join-Path $outputDir "$exeName.sha256") -Encoding ascii
  Get-FileHash (Join-Path $outputDir $zipName) -Algorithm SHA256 |
    ForEach-Object { "$($_.Hash.ToLowerInvariant())  $zipName" } |
    Set-Content -Path (Join-Path $outputDir "$zipName.sha256") -Encoding ascii

  Write-Host "Windows x64 local package ready: $outputDir"
  Get-Item (Join-Path $outputDir $exeName), (Join-Path $outputDir $zipName) |
    Select-Object FullName, Length
} finally {
  Remove-Item Env:NIUNIU_VC_RUNTIME_DIR -ErrorAction SilentlyContinue
  Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
}
