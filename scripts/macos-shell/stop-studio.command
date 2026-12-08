#!/bin/bash
# 停止 OC Asset Studio 后端服务（不删除任何数据）
set -u
CACHE_ROOT="/Volumes/LQ1000/build-cache.noindex/oc-asset-studio"
PIDFILE="${CACHE_ROOT}/studio.pid"

if [ -f "${PIDFILE}" ]; then
  PID="$(cat "${PIDFILE}" 2>/dev/null || true)"
  if [ -n "${PID}" ] && kill -0 "${PID}" 2>/dev/null; then
    kill "${PID}" 2>/dev/null || true
    sleep 1
    if kill -0 "${PID}" 2>/dev/null; then
      kill -9 "${PID}" 2>/dev/null || true
    fi
    echo "已停止 OC Asset Studio（进程号 ${PID}）。"
  else
    echo "进程不存在（记录值 ${PID:-空}），可能已停止。"
  fi
  rm -f "${PIDFILE}"
else
  echo "未找到 pid 文件，可能未通过 .app 启动。端口占用请用 lsof 自行检查。"
fi
