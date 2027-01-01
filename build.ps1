# PicoRoom 빌드 스크립트
#   사용법:  PowerShell 에서  .\build.ps1
#   결과물:  dist\PicoRoom\ (무설치 포터블 폴더) + dist\PicoRoom_v버전.zip
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

# 1) 의존성 확인 (없으면 자동 다운로드)
$wv2Core = Join-Path $root 'deps\webview2\Microsoft.Web.WebView2.Core.dll'
$wv2WinForms = Join-Path $root 'deps\webview2\Microsoft.Web.WebView2.WinForms.dll'
$wv2Loader = Join-Path $root 'deps\webview2\WebView2Loader.dll'
$librawDll = Join-Path $root 'deps\libraw\raw_r.dll'
$ortWasm = Join-Path $root 'www\vendor\ort\ort-wasm-simd.wasm'
if (-not ((Test-Path $wv2Core) -and (Test-Path $wv2WinForms) -and (Test-Path $wv2Loader) -and (Test-Path $librawDll) -and (Test-Path $ortWasm) -and (Test-Path "$root\models\u2netp.onnx"))) {
  & powershell -ExecutionPolicy Bypass -File "$root\fetch-deps.ps1"
  if ($LASTEXITCODE -ne 0) { throw "의존성 다운로드 실패" }
}

# 2) C# 컴파일러 찾기 (vswhere 우선, Visual Studio 모든 에디션 / Build Tools 호환)
$csc = $null
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (Test-Path $vswhere) {
  $found = & $vswhere -latest -products * -requires Microsoft.Component.MSBuild -find 'MSBuild\**\Bin\Roslyn\csc.exe' 2>$null | Select-Object -First 1
  if ($found -and (Test-Path $found)) { $csc = $found }
}
if (-not $csc) {
  $candidates = @(
    "${env:ProgramFiles}\Microsoft Visual Studio\2022\Enterprise\MSBuild\Current\Bin\Roslyn\csc.exe",
    "${env:ProgramFiles}\Microsoft Visual Studio\2022\Professional\MSBuild\Current\Bin\Roslyn\csc.exe",
    "${env:ProgramFiles}\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin\Roslyn\csc.exe",
    "${env:ProgramFiles(x86)}\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\Roslyn\csc.exe",
    "${env:ProgramFiles}\Microsoft Visual Studio\2019\Enterprise\MSBuild\Current\Bin\Roslyn\csc.exe",
    "${env:ProgramFiles}\Microsoft Visual Studio\2019\Professional\MSBuild\Current\Bin\Roslyn\csc.exe",
    "${env:ProgramFiles}\Microsoft Visual Studio\2019\Community\MSBuild\Current\Bin\Roslyn\csc.exe",
    "${env:ProgramFiles(x86)}\Microsoft Visual Studio\2019\BuildTools\MSBuild\Current\Bin\Roslyn\csc.exe"
  )
  $csc = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $csc) {
  $wild = Get-ChildItem "${env:ProgramFiles}\Microsoft Visual Studio\*\*\MSBuild\Current\Bin\Roslyn\csc.exe", "${env:ProgramFiles(x86)}\Microsoft Visual Studio\*\*\MSBuild\Current\Bin\Roslyn\csc.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($wild) { $csc = $wild.FullName }
}
if (-not $csc) { throw "C# 컴파일러(csc.exe)를 찾지 못했습니다. Visual Studio Build Tools 를 설치해 주세요." }

$fw = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"
$refs = @(
  "/r:$fw\System.dll",
  "/r:$fw\System.Core.dll",
  "/r:$fw\System.Drawing.dll",
  "/r:$fw\System.Windows.Forms.dll",
  "/r:$fw\System.Web.Extensions.dll",
  "/r:$fw\System.IO.Compression.dll",
  "/r:$fw\System.IO.Compression.FileSystem.dll",
  "/r:$fw\System.Xaml.dll",
  "/r:$fw\WPF\PresentationCore.dll",
  "/r:$fw\WPF\WindowsBase.dll",
  "/r:$wv2Core",
  "/r:$wv2WinForms"
)

New-Item -ItemType Directory -Force -Path "$root\assets","$root\dist","$root\obj" | Out-Null

# 3) 아이콘 생성 (없을 때만)
if (-not (Test-Path "$root\assets\app.ico")) {
  & $csc /nologo /noconfig /target:exe /out:"$root\obj\IconGen.exe" "/r:$fw\System.Drawing.dll" "$root\tools\IconGen.cs"
  if ($LASTEXITCODE -ne 0) { throw "아이콘 생성기 빌드 실패" }
  & "$root\obj\IconGen.exe" "$root\assets\app.ico"
}

# 4) 버전 읽기
$ver = (Select-String -Path "$root\src\AppInfo.cs" -Pattern 'Version = "([^"]+)"').Matches[0].Groups[1].Value
Write-Host "Building PicoRoom v$ver (x64) ..." -ForegroundColor Cyan

# 5) 포터블 스테이징 폴더 준비
$outDir = Join-Path $root 'dist\PicoRoom'
if (Test-Path $outDir) { Remove-Item -Recurse -Force $outDir }
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

# 6) 컴파일
$src = Get-ChildItem "$root\src\*.cs" | ForEach-Object { $_.FullName }
& $csc /nologo /noconfig /target:winexe /platform:x64 /optimize+ /codepage:65001 /langversion:latest /nowarn:1701,1702 `
  /out:"$outDir\PicoRoom.exe" /win32icon:"$root\assets\app.ico" /win32manifest:"$root\app.manifest" `
  /resource:"$root\assets\app.ico,PicoRoom.app.ico" @refs @src
if ($LASTEXITCODE -ne 0) { throw "빌드 실패" }

# 7) 런타임 DLL / 리소스 복사
Copy-Item $wv2Core, $wv2WinForms, $wv2Loader $outDir -Force
Get-ChildItem "$root\deps\libraw\*.dll" -ErrorAction SilentlyContinue | ForEach-Object {
  Copy-Item $_.FullName $outDir -Force
}
Copy-Item "$root\www" (Join-Path $outDir 'www') -Recurse -Force
Copy-Item "$root\models" (Join-Path $outDir 'models') -Recurse -Force
Copy-Item "$root\licenses" (Join-Path $outDir 'licenses') -Recurse -Force
Copy-Item "$root\LICENSE" (Join-Path $outDir 'LICENSE') -Force
New-Item -ItemType Directory -Force -Path (Join-Path $outDir 'presets\myfilters'), (Join-Path $outDir 'presets\develop'), (Join-Path $outDir 'presets\sets'), (Join-Path $outDir 'presets\watermarks') | Out-Null

# 8) 배포용 ZIP
$zip = Join-Path $root "dist\PicoRoom_v$ver.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($outDir, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $true)

$folderBytes = (Get-ChildItem $outDir -Recurse -File | Measure-Object -Property Length -Sum).Sum
$zipBytes = (Get-Item $zip).Length
Write-Host ("완료: dist\PicoRoom\ ({0:N2} MB), dist\PicoRoom_v{1}.zip ({2:N2} MB)" -f ($folderBytes/1MB), $ver, ($zipBytes/1MB)) -ForegroundColor Green
