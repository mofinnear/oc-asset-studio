#!/usr/bin/env bash
# 打包 OC Asset Studio 的 macOS .app（v1.10 起有可复现的打包脚本）
#
# 产物结构：
#   <APP_OUT>/OC-Asset-Studio.app
#     Contents/Info.plist              （由 Info.plist.template 填占位符生成）
#     Contents/MacOS/OC-Asset-Studio   （Swift + WKWebView 原生壳）
#     Contents/Resources/AppIcon.icns  （应用图标，Dock / 访达里显示）
#     Contents/Resources/bin/          （后端服务与两个辅助可执行文件）
#     Contents/Resources/dist/         （前端构建产物）
#     Contents/Resources/使用说明.md     （应用包内简版说明）
#     Contents/Resources/停止 OC Asset Studio.command
#
# 规矩：
#   - 构建产物与缓存一律放 /Volumes/LQ1000，不写内置盘临时目录
#   - 图标必须先放进包里、再签名，否则签名会失效
#   - 只做 ad-hoc 本地签名，不做 Apple 公证
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${SRC_DIR}/../.." && pwd)"

APP_NAME="OC-Asset-Studio"
CACHE_ROOT="${OC_STUDIO_CACHE_ROOT:-/Volumes/LQ1000/build-cache.noindex/oc-asset-studio}"
APP_OUT="${OC_STUDIO_APP_OUT:-${CACHE_ROOT}/app-v20}"
APP="${APP_OUT}/${APP_NAME}.app"

SHELL_BIN="${OC_STUDIO_SHELL_BIN:-${CACHE_ROOT}/native-shell-v20/OC-Asset-Studio}"
BACKEND_BIN="${OC_STUDIO_BACKEND_BIN:-${CACHE_ROOT}/backend-target/release/oc-asset-studio}"
BACKFILL_BIN="${OC_STUDIO_BACKFILL_BIN:-${CACHE_ROOT}/backend-target/release/backfill-provenance}"
LOG_BIN="${OC_STUDIO_LOG_BIN:-${CACHE_ROOT}/backend-target/release/studio-log}"
DIST_DIR="${OC_STUDIO_DIST_DIR:-${CACHE_ROOT}/dist-v20}"
ICON_PNG="${OC_STUDIO_ICON_PNG:-${REPO_ROOT}/assets/icon/oc-asset-studio-icon-1024.png}"
DOC_SIMPLE="${OC_STUDIO_DOC_SIMPLE:-${REPO_ROOT}/docs/使用说明-应用包内简版.md}"
STOP_CMD_SRC="${OC_STUDIO_STOP_CMD:-${SRC_DIR}/stop-studio.command}"
PLIST_TEMPLATE="${OC_STUDIO_PLIST_TEMPLATE:-${SRC_DIR}/Info.plist.template}"

VERSION="${OC_STUDIO_VERSION:-0.1.10}"
BUILD_DATE="${OC_STUDIO_BUILD_DATE:-$(date +%Y-%m-%d)}"
COMMIT="${OC_STUDIO_COMMIT:-unknown}"
FRONTEND_COMMIT="${OC_STUDIO_FRONTEND_COMMIT:-unknown}"
SHELL_COMMIT="${OC_STUDIO_SHELL_COMMIT:-unknown}"
DATA_PATHS="${OC_STUDIO_DATA_PATHS:-/Volumes/JD_SSD/00_Agents/Antigravity/工作区/x-wallpaper-studio/.studio-db/library.db}"

for f in "${SHELL_BIN}" "${BACKEND_BIN}" "${DIST_DIR}/index.html" "${ICON_PNG}" "${PLIST_TEMPLATE}"; do
  if [ ! -e "${f}" ]; then
    echo "缺少必需输入：${f}" >&2
    exit 1
  fi
done

echo "== 1/6 清空暂存目录 =="
mkdir -p "${APP_OUT}"
if [ -e "${APP}" ]; then
  # 规矩：删除一律走 safe-rm（挪进 99_待删除，可撤销），不直接 rm -rf
  SAFE_RM="/Volumes/JD_SSD/10_代码/agent-house-rules/bin/safe-rm"
  if [ -x "${SAFE_RM}" ]; then
    "${SAFE_RM}" --原因 "重新打包 v1.10 前清掉旧的暂存包" "${APP}"
  else
    echo "找不到 safe-rm（${SAFE_RM}），请先处理旧包再打包。" >&2
    exit 1
  fi
fi
mkdir -p "${APP}/Contents/MacOS" "${APP}/Contents/Resources/bin" "${APP}/Contents/Resources/dist"

echo "== 2/6 放入原生壳与后端 =="
cp "${SHELL_BIN}" "${APP}/Contents/MacOS/OC-Asset-Studio"
chmod +x "${APP}/Contents/MacOS/OC-Asset-Studio"
cp "${BACKEND_BIN}" "${APP}/Contents/Resources/bin/oc-asset-studio"
chmod +x "${APP}/Contents/Resources/bin/oc-asset-studio"
if [ -e "${BACKFILL_BIN}" ]; then
  cp "${BACKFILL_BIN}" "${APP}/Contents/Resources/bin/backfill-provenance"
  chmod +x "${APP}/Contents/Resources/bin/backfill-provenance"
fi
if [ -e "${LOG_BIN}" ]; then
  cp "${LOG_BIN}" "${APP}/Contents/Resources/bin/studio-log"
  chmod +x "${APP}/Contents/Resources/bin/studio-log"
fi

echo "== 3/6 放入前端 =="
cp -R "${DIST_DIR}/." "${APP}/Contents/Resources/dist/"

echo "== 4/6 由 master PNG 生成 .icns =="
ICONSET="${CACHE_ROOT}/iconset-build/AppIcon.iconset"
# 固定十个文件名，sips 每次覆盖写，不做删除
mkdir -p "${ICONSET}"
sips -z 16 16     "${ICON_PNG}" --out "${ICONSET}/icon_16x16.png"        >/dev/null
sips -z 32 32     "${ICON_PNG}" --out "${ICONSET}/icon_16x16@2x.png"     >/dev/null
sips -z 32 32     "${ICON_PNG}" --out "${ICONSET}/icon_32x32.png"        >/dev/null
sips -z 64 64     "${ICON_PNG}" --out "${ICONSET}/icon_32x32@2x.png"     >/dev/null
sips -z 128 128   "${ICON_PNG}" --out "${ICONSET}/icon_128x128.png"      >/dev/null
sips -z 256 256   "${ICON_PNG}" --out "${ICONSET}/icon_128x128@2x.png"   >/dev/null
sips -z 256 256   "${ICON_PNG}" --out "${ICONSET}/icon_256x256.png"      >/dev/null
sips -z 512 512   "${ICON_PNG}" --out "${ICONSET}/icon_256x256@2x.png"   >/dev/null
sips -z 512 512   "${ICON_PNG}" --out "${ICONSET}/icon_512x512.png"      >/dev/null
sips -z 1024 1024 "${ICON_PNG}" --out "${ICONSET}/icon_512x512@2x.png"   >/dev/null
iconutil -c icns "${ICONSET}" -o "${APP}/Contents/Resources/AppIcon.icns"
sips -g pixelWidth -g pixelHeight "${APP}/Contents/Resources/AppIcon.icns"

echo "== 5/6 生成 Info.plist 与包内说明 =="
python3 - "${PLIST_TEMPLATE}" "${APP}/Contents/Info.plist" \
  "${VERSION}" "${BUILD_DATE}" "${COMMIT}" "${FRONTEND_COMMIT}" "${SHELL_COMMIT}" "${DATA_PATHS}" <<'PY'
import sys
src, dst = sys.argv[1], sys.argv[2]
keys = ['__VERSION__', '__BUILD_DATE__', '__COMMIT__', '__FRONTEND_COMMIT__', '__SHELL_COMMIT__', '__DATA_PATHS__']
vals = dict(zip(keys, sys.argv[3:9]))
text = open(src, encoding='utf-8').read()
for k, v in vals.items():
    text = text.replace(k, v)
left = [k for k in keys if k in text]
assert not left, 'Info.plist 仍有未替换占位符: %s' % left
open(dst, 'w', encoding='utf-8').write(text)
print('Info.plist 已生成')
PY
if [ -e "${DOC_SIMPLE}" ]; then
  cp "${DOC_SIMPLE}" "${APP}/Contents/Resources/使用说明.md"
fi
if [ -e "${STOP_CMD_SRC}" ]; then
  cp "${STOP_CMD_SRC}" "${APP}/Contents/Resources/停止 OC Asset Studio.command"
  chmod +x "${APP}/Contents/Resources/停止 OC Asset Studio.command"
fi

echo "== 6/6 ad-hoc 签名并校验（图标已放入，签名覆盖资源） =="
codesign --force --deep --sign - "${APP}"
codesign --verify --deep --strict "${APP}"
codesign -dv --verbose=2 "${APP}" 2>&1 | sed -n '1,12p'
echo "已生成：${APP}"
du -sh "${APP}"
