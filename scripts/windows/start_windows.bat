@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0\..\.."

if exist "dist-windows\oc-asset-studio.exe" (
    set "OC_STUDIO_PORT=8788"
    set "OC_STUDIO_DIST_DIR=%CD%\dist-windows\dist"
    start "" "http://127.0.0.1:8788"
    "dist-windows\oc-asset-studio.exe"
) else (
    echo 首次运行，正在自动编译前后端...
    powershell -ExecutionPolicy Bypass -File "%~dp0build_and_run.ps1"
)
