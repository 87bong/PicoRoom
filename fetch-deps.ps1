# PicoRoom 의존성 다운로드 및 스테이징 스크립트
#   - Microsoft.Web.WebView2 (NuGet)
#   - Sdcb.LibRaw.runtime.win64 (NuGet, libraw.dll x64)
#   - onnxruntime-web@1.18.0 (single-thread SIMD WASM)
#   - u2netp.onnx (4.7MB Apache 2.0)
#   - 오픈소스 라이선스 원문 (licenses/)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$deps = Join-Path $root 'deps'
$wv2Dir = Join-Path $deps 'webview2'
$librawDir = Join-Path $deps 'libraw'
$ortDir = Join-Path $root 'www\vendor\ort'
$modelsDir = Join-Path $root 'models'
$licensesDir = Join-Path $root 'licenses'
$tmpDir = Join-Path $deps '_tmp'

New-Item -ItemType Directory -Force -Path $wv2Dir, $librawDir, $ortDir, $modelsDir, $licensesDir, $tmpDir | Out-Null

function Get-File($url, $dest) {
    Write-Host "Downloading $url ..." -ForegroundColor Gray
    Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing -Headers @{ 'User-Agent' = 'PicoRoom-Build/1.0' }
}

function Expand-NuPkg($nupkgPath, $extractDir) {
    if (Test-Path $extractDir) { Remove-Item -Recurse -Force $extractDir }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($nupkgPath, $extractDir)
}

# 1) Microsoft.Web.WebView2
if (-not (Test-Path (Join-Path $wv2Dir 'Microsoft.Web.WebView2.Core.dll'))) {
    Write-Host "[1/5] Microsoft.Web.WebView2" -ForegroundColor Cyan
    $idx = Invoke-RestMethod -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/index.json' -UseBasicParsing
    $stable = $idx.versions | Where-Object { $_ -match '^1\.0\.\d+\.\d+$' } | Select-Object -Last 1
    if (-not $stable) { $stable = '1.0.2903.40' }
    Write-Host "  Selected version: $stable"
    $nupkg = Join-Path $tmpDir "webview2.$stable.nupkg"
    Get-File "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$stable/microsoft.web.webview2.$stable.nupkg" $nupkg
    $ext = Join-Path $tmpDir 'webview2_ext'
    Expand-NuPkg $nupkg $ext
    Copy-Item (Join-Path $ext 'lib\net462\Microsoft.Web.WebView2.Core.dll') $wv2Dir -Force
    Copy-Item (Join-Path $ext 'lib\net462\Microsoft.Web.WebView2.WinForms.dll') $wv2Dir -Force
    Copy-Item (Join-Path $ext 'runtimes\win-x64\native\WebView2Loader.dll') $wv2Dir -Force
    $wvLic = Get-ChildItem $ext -Filter 'LICENSE*' -File | Select-Object -First 1
    if ($wvLic) { Copy-Item $wvLic.FullName (Join-Path $licensesDir 'LICENSE-WebView2.txt') -Force }
} else {
    Write-Host "[1/5] Microsoft.Web.WebView2 (cached)" -ForegroundColor DarkGray
}

# 2) Sdcb.LibRaw.runtime.win64
if (-not (Get-ChildItem $librawDir -Filter '*.dll' -ErrorAction SilentlyContinue)) {
    Write-Host "[2/5] Sdcb.LibRaw.runtime.win64" -ForegroundColor Cyan
    $idx = Invoke-RestMethod -Uri 'https://api.nuget.org/v3-flatcontainer/sdcb.libraw.runtime.win64/index.json' -UseBasicParsing
    $stable = $idx.versions | Where-Object { $_ -notmatch '-' } | Select-Object -Last 1
    if (-not $stable) { $stable = $idx.versions | Select-Object -Last 1 }
    Write-Host "  Selected version: $stable"
    $nupkg = Join-Path $tmpDir "libraw.$stable.nupkg"
    Get-File "https://api.nuget.org/v3-flatcontainer/sdcb.libraw.runtime.win64/$stable/sdcb.libraw.runtime.win64.$stable.nupkg" $nupkg
    $ext = Join-Path $tmpDir 'libraw_ext'
    Expand-NuPkg $nupkg $ext
    $nativeDlls = Get-ChildItem (Join-Path $ext 'runtimes\win-x64\native') -Filter '*.dll' -File -ErrorAction SilentlyContinue
    if (-not $nativeDlls) {
        $nativeDlls = Get-ChildItem $ext -Recurse -Filter '*.dll' -File
    }
    if (-not $nativeDlls) { throw "Sdcb.LibRaw.runtime.win64 패키지에서 DLL을 찾지 못했습니다." }
    foreach ($dll in $nativeDlls) {
        Copy-Item $dll.FullName $librawDir -Force
        Write-Host "  Extracted: $($dll.Name) ($([Math]::Round($dll.Length/1KB)) KB)"
    }
} else {
    Write-Host "[2/5] Sdcb.LibRaw.runtime.win64 (cached)" -ForegroundColor DarkGray
}

# 3) ONNX Runtime Web 1.18.0 (single-thread SIMD WASM - no COOP/COEP needed)
$ortJs = Join-Path $ortDir 'ort.wasm.min.js'
$ortWasm = Join-Path $ortDir 'ort-wasm-simd.wasm'
$ortLic = Join-Path $licensesDir 'LICENSE-ONNXRuntime.txt'
if (-not (Test-Path $ortJs)) {
    Write-Host "[3/5] onnxruntime-web@1.18.0 (js)" -ForegroundColor Cyan
    Get-File 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/ort.wasm.min.js' $ortJs
}
if (-not (Test-Path $ortWasm)) {
    Write-Host "[3/5] onnxruntime-web@1.18.0 (wasm)" -ForegroundColor Cyan
    Get-File 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/ort-wasm-simd.wasm' $ortWasm
}
if (-not (Test-Path $ortLic)) {
    Get-File 'https://raw.githubusercontent.com/microsoft/onnxruntime/main/LICENSE' $ortLic
}
Write-Host "  ort.wasm.min.js: $([Math]::Round((Get-Item $ortJs).Length/1KB)) KB"
Write-Host "  ort-wasm-simd.wasm: $([Math]::Round((Get-Item $ortWasm).Length/1KB)) KB"

# 4) U2-Netp (Apache 2.0, ~4.7MB)
$u2net = Join-Path $modelsDir 'u2netp.onnx'
if (-not (Test-Path $u2net)) {
    Write-Host "[4/5] u2netp.onnx (Apache 2.0)" -ForegroundColor Cyan
    Get-File 'https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx' $u2net
    $len = (Get-Item $u2net).Length
    if ($len -lt 4000000 -or $len -gt 6000000) {
        throw "u2netp.onnx 크기가 예상 범위를 벗어났습니다: $len bytes"
    }
    $bytes = [System.IO.File]::ReadAllBytes($u2net)[0..15]
    $ascii = [System.Text.Encoding]::ASCII.GetString($bytes)
    if ($ascii -match '<!DOC|<html') {
        throw "u2netp.onnx 파일이 HTML 응답입니다."
    }
    Write-Host "  u2netp.onnx: $([Math]::Round($len/1MB, 2)) MB"
} else {
    Write-Host "[4/5] u2netp.onnx (cached)" -ForegroundColor DarkGray
}

# 5) Open-Source License texts
Write-Host "[5/5] Open-source licenses" -ForegroundColor Cyan
$apacheLic = Join-Path $licensesDir 'LICENSE-Apache-2.0-U2Net.txt'
if (-not (Test-Path $apacheLic)) {
    Get-File 'https://raw.githubusercontent.com/xuebinqin/U-2-Net/master/LICENSE' $apacheLic
}
$lgplLic = Join-Path $licensesDir 'LICENSE-LGPL-2.1-LibRaw.txt'
if (-not (Test-Path $lgplLic)) {
    Get-File 'https://raw.githubusercontent.com/LibRaw/LibRaw/master/LICENSE.LGPL' $lgplLic
}

$notices = @"
PicoRoom - Third-Party Open-Source Software Notices
===================================================

This distribution of PicoRoom incorporates the following third-party
open-source components. All included components permit commercial use
and redistribution under their respective licenses.

1. U-2-Net (u2netp.onnx)
   Source : https://github.com/xuebinqin/U-2-Net
   Model  : https://github.com/danielgatis/rembg/releases/tag/v0.0.0
   License: Apache License 2.0 (see LICENSE-Apache-2.0-U2Net.txt)
   Usage  : Unmodified offline salient object segmentation model.

2. ONNX Runtime Web (onnxruntime-web 1.18.0)
   Source : https://github.com/microsoft/onnxruntime
   License: MIT License (see LICENSE-ONNXRuntime.txt)
   Usage  : Browser/WebView2 WASM inference engine for u2netp.onnx.

3. Microsoft Edge WebView2 SDK (Microsoft.Web.WebView2)
   Source : https://developer.microsoft.com/en-us/microsoft-edge/webview2/
   License: Microsoft WebView2 SDK License (see LICENSE-WebView2.txt)
   Usage  : Embedded desktop web runtime host.

4. LibRaw (via Sdcb.LibRaw.runtime.win64)
   Source : https://www.libraw.org/
   License: LGPL 2.1 or CDDL 1.0 (see LICENSE-LGPL-2.1-LibRaw.txt)
   Usage  : Dynamically linked unmodified shared library (libraw.dll) for
            decoding camera RAW image formats. Users may replace the DLL
            with a compatible build of LibRaw.
"@
[System.IO.File]::WriteAllText((Join-Path $licensesDir 'THIRD_PARTY_NOTICES.txt'), $notices, [System.Text.Encoding]::UTF8)

if (Test-Path $tmpDir) { Remove-Item -Recurse -Force $tmpDir }
Write-Host "의존성 준비 완료!" -ForegroundColor Green
