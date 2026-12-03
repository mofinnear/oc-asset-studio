#!/usr/bin/env bash
set -euo pipefail

CACHE_ROOT="/Volumes/LQ1000/build-cache.noindex/oc-asset-studio"
TARGET_DIR="/Volumes/LQ1000/oc-asset-studio-target.noindex"
REPO_ROOT="/Volumes/JD_SSD/10_代码/oc-asset-studio"

mkdir -p "$CACHE_ROOT/thumbs" "$CACHE_ROOT/dist" "$CACHE_ROOT/vite-cache" "$TARGET_DIR"

if [ ! -x "$TARGET_DIR/release/oc-asset-studio" ]; then
  echo "正在编译 Rust 后端 (release)..."
  (cd "$REPO_ROOT/backend" && CARGO_TARGET_DIR="$TARGET_DIR" cargo build --release)
fi

if [ ! -f "$CACHE_ROOT/dist/index.html" ]; then
  echo "正在构建前端静态资源..."
  "$REPO_ROOT/scripts/build_frontend.sh"
fi

echo "启动 OC Asset Studio → http://127.0.0.1:${OC_STUDIO_PORT:-8788}"
exec "$TARGET_DIR/release/oc-asset-studio"
