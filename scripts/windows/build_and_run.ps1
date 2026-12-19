# OC Asset Studio — Windows 一键编译与启动脚本
# 用法（PowerShell）：
#   powershell -ExecutionPolicy Bypass -File .\scripts\windows\build_and_run.ps1
# 仅编译不启动：
#   powershell -ExecutionPolicy Bypass -File .\scripts\windows\build_and_run.ps1 -BuildOnly

param(
    [switch]$BuildOnly,
    [int]$Port = 8788,
    [string]$DataDir = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$FrontendDir = Join-Path $RepoRoot "frontend"
$BackendDir = Join-Path $RepoRoot "backend"
$OutDir = Join-Path $RepoRoot "dist-windows"
$DistDir = Join-Path $OutDir "dist"

Write-Host "== [1/3] 编译前端 (React + Vite) ==" -ForegroundColor Cyan
Push-Location $FrontendDir
try {
    if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
        npm install
    }
    $env:OC_STUDIO_DIST_DIR = $DistDir
    npm run build
} finally {
    Pop-Location
}

Write-Host "== [2/3] 编译后端 (Rust Release) ==" -ForegroundColor Cyan
Push-Location $BackendDir
try {
    cargo build --release --bin oc-asset-studio
} finally {
    Pop-Location
}

Write-Host "== [3/3] 整理绿色运行目录: $OutDir ==" -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$ExeSrc = Join-Path $BackendDir "target\release\oc-asset-studio.exe"
$ExeDst = Join-Path $OutDir "oc-asset-studio.exe"
Copy-Item -Force $ExeSrc $ExeDst

if (-not (Test-Path (Join-Path $DistDir "index.html"))) {
    $FallbackDist = Join-Path $FrontendDir "dist"
    if (Test-Path (Join-Path $FallbackDist "index.html")) {
        if (Test-Path $DistDir) { Remove-Item -Recurse -Force $DistDir }
        Copy-Item -Recurse -Force $FallbackDist $DistDir
    }
}

Write-Host ""
Write-Host "编译完成！运行目录：$OutDir" -ForegroundColor Green
Write-Host "  - 可执行文件：$ExeDst"
Write-Host "  - 前端静态目录：$DistDir"
Write-Host "  - 默认数据目录：%LOCALAPPDATA%\OC-Asset-Studio（可通过环境变量 OC_STUDIO_DIR 覆盖）"

if (-not $BuildOnly) {
    if ($DataDir -ne "") {
        $env:OC_STUDIO_DIR = $DataDir
    }
    $env:OC_STUDIO_PORT = "$Port"
    $env:OC_STUDIO_DIST_DIR = $DistDir
    Write-Host ""
    Write-Host "正在启动 OC Asset Studio：http://127.0.0.1:$Port ..." -ForegroundColor Yellow
    Start-Process "http://127.0.0.1:$Port"
    & $ExeDst
}
