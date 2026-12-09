#!/usr/bin/env bash
# 开发环境一键拉起：后端 (cargo run serve) + 前端 (Vite)，Ctrl-C 一起停。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PORT="${PORT:-8080}"
WEB_PORT="${WEB_PORT:-5173}"

for bin in cargo pnpm node; do
  command -v "$bin" >/dev/null 2>&1 || { echo "缺少 $bin" >&2; exit 1; }
done

backend_pid=""
vite_pid=""
cleanup() {
  for pid in "$backend_pid" "$vite_pid"; do
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
}
trap cleanup EXIT INT TERM

echo "→ 后端 http://127.0.0.1:${PORT}（首次会先编译）"
cargo build --quiet || { echo "编译失败" >&2; exit 1; }
./target/debug/music-robot serve --host 127.0.0.1 --port "${PORT}" &
backend_pid=$!

# 等后端就绪；它挂了就立刻报错，不把 Vite 单独晾着
for _ in $(seq 1 120); do
  if curl -fsS "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1; then
    echo "✓ 后端就绪"
    break
  fi
  kill -0 "$backend_pid" 2>/dev/null || { echo "后端进程已退出，先看上面的编译错误" >&2; exit 1; }
  sleep 0.3
done

echo "→ 前端 http://127.0.0.1:${WEB_PORT}（Ctrl-C 退出，后端一起停）"
( cd apps/web && exec ./node_modules/.bin/vite --host 127.0.0.1 --port "${WEB_PORT}" ) &
vite_pid=$!
wait "$vite_pid"
