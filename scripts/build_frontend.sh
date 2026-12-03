#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="/Volumes/JD_SSD/10_代码/oc-asset-studio"
DEPS_DIR="/Volumes/LQ1000/build-cache.noindex/oc-asset-studio/frontend-deps"
NPM_CACHE="/Volumes/LQ1000/build-cache.noindex/npm-cache"

mkdir -p "$DEPS_DIR" "$NPM_CACHE"
if [ ! -d "$DEPS_DIR/node_modules" ]; then
  cp "$REPO_ROOT/frontend/package.json" "$DEPS_DIR/package.json"
  npm --prefix "$DEPS_DIR" --cache "$NPM_CACHE" install --no-audit --no-fund
fi
ln -sfn "$DEPS_DIR/node_modules" "$REPO_ROOT/frontend/node_modules"

cd "$REPO_ROOT/frontend"
npm run build
