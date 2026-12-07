#!/usr/bin/env bash
# 编译 OC Asset Studio 的 macOS 原生窗口壳（Swift + WKWebView）
#
# 产物：/Volumes/LQ1000/build-cache.noindex/oc-asset-studio/native-shell/OC-Asset-Studio
# 说明：
#   - 构建产物与缓存一律放 /Volumes/LQ1000，不写内置盘临时目录
#   - -target 固定 arm64-apple-macosx12.0，与 Info.plist 的 LSMinimumSystemVersion 对齐
#   - 只链接系统框架（AppKit / WebKit），不需要内嵌 framework
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${OC_STUDIO_SHELL_OUT:-/Volumes/LQ1000/build-cache.noindex/oc-asset-studio/native-shell}"
TARGET="${OC_STUDIO_SHELL_TARGET:-arm64-apple-macosx12.0}"

mkdir -p "${OUT_DIR}"

xcrun swiftc \
  -swift-version 5 \
  -target "${TARGET}" \
  -O \
  -framework AppKit \
  -framework WebKit \
  "${SRC_DIR}/main.swift" \
  -o "${OUT_DIR}/OC-Asset-Studio"

echo "已生成：${OUT_DIR}/OC-Asset-Studio"
file "${OUT_DIR}/OC-Asset-Studio"
