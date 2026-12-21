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

function Assert-LastExitCode([string]$Step) {
    if ($LASTEXITCODE -ne 0) {
        throw "$Step 失败（退出码 $LASTEXITCODE），已停止后续步骤。"
    }
}

Write-Host "== [1/3] 编译前端 (React + Vite) ==" -ForegroundColor Cyan
Push-Location $FrontendDir
try {
    if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
        if (Test-Path (Join-Path $FrontendDir "package-lock.json")) {
            npm ci
        } else {
            npm install
        }
        Assert-LastExitCode "安装前端依赖"
    }
    $env:OC_STUDIO_DIST_DIR = $DistDir
    npm run build
    Assert-LastExitCode "编译前端"
} finally {
    Pop-Location
}

Write-Host "== [2/3] 编译后端 (Rust Release) ==" -ForegroundColor Cyan
Push-Location $BackendDir
try {
    cargo build --release --bin oc-asset-studio --bin oc-asset-studio-desktop --bin studio-log
    Assert-LastExitCode "编译后端"
} finally {
    Pop-Location
}

Write-Host "== [3/3] 整理绿色运行目录: $OutDir ==" -ForegroundColor Cyan
$running = Get-Process -Name "oc-asset-studio", "OC Asset Studio" -ErrorAction SilentlyContinue
if ($running) {
    throw "检测到 oc-asset-studio 或 OC Asset Studio 正在运行（PID: $($running.Id -join ', ')）。请先停止正在运行的实例，再重新运行本脚本。"
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$ExeSrc = Join-Path $BackendDir "target\release\oc-asset-studio.exe"
$ExeDst = Join-Path $OutDir "oc-asset-studio.exe"
Copy-Item -Force $ExeSrc $ExeDst

$DesktopExeSrc = Join-Path $BackendDir "target\release\oc-asset-studio-desktop.exe"
$DesktopExeDst = Join-Path $OutDir "OC Asset Studio.exe"
Copy-Item -Force $DesktopExeSrc $DesktopExeDst

$LogExeSrc = Join-Path $BackendDir "target\release\studio-log.exe"
$LogExeDst = Join-Path $OutDir "studio-log.exe"
if (Test-Path $LogExeSrc) {
    Copy-Item -Force $LogExeSrc $LogExeDst
}

if (-not (Test-Path (Join-Path $DistDir "index.html"))) {
    $FallbackDist = Join-Path $FrontendDir "dist"
    if (Test-Path (Join-Path $FallbackDist "index.html")) {
        New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
        Copy-Item -Recurse -Force (Join-Path $FallbackDist "*") $DistDir
    }
}

$BatPath = Join-Path $OutDir "启动 OC Asset Studio.bat"
$BatContent = @'
@echo off
setlocal
set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"
set "PORT=8788"
set "URL=http://127.0.0.1:%PORT%"

rem If already running, open browser directly
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri '%URL%/api/summary' -UseBasicParsing -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if not %errorlevel%==0 goto :start_server
echo [OC Asset Studio] Server is already running at %URL%. Opening browser...
start "" "%URL%"
exit /b 0

:start_server
set "OC_STUDIO_PORT=%PORT%"
set "OC_STUDIO_DIST_DIR=%APP_DIR%\dist"
if "%OC_STUDIO_DIR%"=="" set "OC_STUDIO_DIR=%APP_DIR%\data"

echo [OC Asset Studio] Starting local server (%URL%) ...
echo [OC Asset Studio] Data dir: %OC_STUDIO_DIR%
echo [OC Asset Studio] Close this window to stop the server.

rem Poll until ready, then open default browser
start "" /b powershell -NoProfile -Command "for ($i=0; $i -lt 40; $i++) { Start-Sleep -Milliseconds 250; try { $r = Invoke-WebRequest -Uri '%URL%/api/summary' -UseBasicParsing -TimeoutSec 1; if ($r.StatusCode -eq 200) { Start-Process '%URL%'; break } } catch {} }"

"%APP_DIR%\oc-asset-studio.exe"
set "RC=%errorlevel%"
if "%RC%"=="0" goto :done
echo.
echo [OC Asset Studio] Server exited abnormally (exit code: %RC%).
pause

:done
endlocal
'@
[System.IO.File]::WriteAllText($BatPath, ($BatContent -replace "`r?`n", "`r`n"), [System.Text.Encoding]::ASCII)

Write-Host ""
Write-Host "编译完成！运行目录：$OutDir" -ForegroundColor Green
Write-Host "  - 桌面端可执行文件：$DesktopExeDst"
Write-Host "  - CLI 可执行文件：$ExeDst"
Write-Host "  - 记账 CLI：$LogExeDst"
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
    $proc = Start-Process -FilePath $ExeDst -WorkingDirectory $OutDir -NoNewWindow -PassThru
    $ready = $false
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 250
        if ($proc.HasExited) { break }
        try {
            $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/summary" -UseBasicParsing -TimeoutSec 1
            if ($resp.StatusCode -eq 200) {
                $ready = $true
                break
            }
        } catch {
            # 服务尚未就绪，继续等待
        }
    }
    if ($ready) {
        Start-Process "http://127.0.0.1:$Port"
    } else {
        Write-Host "服务未在预期时间内就绪，请查看上方日志输出。" -ForegroundColor Yellow
    }
    Wait-Process -Id $proc.Id
    exit $proc.ExitCode
}
