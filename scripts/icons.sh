#!/usr/bin/env bash
# 由 assets/logo.svg 生成 Web 端全部图标。换 logo = 改那个 svg + 跑这条。
#
# 光栅化优先用 rsvg-convert（CI 友好）；macOS 上退回 qlmanage（系统自带）。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

SRC="assets/logo.svg"
OUT="apps/web/public"
[ -f "$SRC" ] || { echo "缺少 $SRC" >&2; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

MASTER="$TMP/master.png"
if command -v rsvg-convert >/dev/null 2>&1; then
  rsvg-convert -w 1024 -h 1024 "$SRC" -o "$MASTER"
elif command -v qlmanage >/dev/null 2>&1; then
  qlmanage -t -s 1024 -o "$TMP" "$SRC" >/dev/null 2>&1
  mv "$TMP/logo.svg.png" "$MASTER"
else
  echo "需要一个 SVG 光栅化工具：brew install librsvg（提供 rsvg-convert）" >&2
  exit 1
fi

resize() {
  sips -z "$1" "$1" "$MASTER" --out "$OUT/$2" >/dev/null
  echo "  $OUT/$2  ($1×$1)"
}

echo "→ 由 $SRC 生成：";
mkdir -p "$OUT"
resize 192 icon-192.png
resize 512 icon-512.png
resize 512 icon-maskable-512.png
resize 180 apple-touch-icon.png
echo "✓ 完成"
