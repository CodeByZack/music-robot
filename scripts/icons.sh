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

# ── Expo / 手机端图标（1024 母版）──
MOBILE="apps/mobile/assets"
mkdir -p "$MOBILE"
sips -z 1024 1024 "$MASTER" --out "$MOBILE/icon.png" >/dev/null
sips -z 1024 1024 "$MASTER" --out "$MOBILE/android-icon-foreground.png" >/dev/null
sips -z 512 512 "$MASTER" --out "$MOBILE/splash-icon.png" >/dev/null
echo "  $MOBILE/icon.png  (1024×1024)"
echo "  $MOBILE/android-icon-foreground.png  (1024×1024)"
echo "  $MOBILE/splash-icon.png  (512×512)"

# ── fnOS fpk 图标（64 / 256，圆角 + 透明角）──
# 飞牛要求图标主体是圆角矩形，不要直角满铺；母版是满幅方图，这里用 Pillow 补圆角。
# 产物已入库，只有换 logo 才需要重跑；没装 Pillow 时跳过并提示，不阻塞其它图标。
FPK_DIR="deploy/fpk"
if "${PYTHON:-python3}" -c 'import PIL' >/dev/null 2>&1; then
  "${PYTHON:-python3}" - "$MASTER" "$FPK_DIR" <<'PY'
import os
import sys

from PIL import Image, ImageDraw

master, out_dir = sys.argv[1], sys.argv[2]
size = 1024
radius = int(size * 0.225)

src = Image.open(master).convert("RGBA")
if src.size != (size, size):
    src = src.resize((size, size), Image.LANCZOS)

mask = Image.new("L", (size, size), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)

icon = Image.new("RGBA", (size, size), (0, 0, 0, 0))
icon.paste(src, (0, 0), mask)

targets = [
    ("ICON.PNG", 64),
    ("ICON_256.PNG", 256),
    ("app/ui/images/icon_64.png", 64),
    ("app/ui/images/icon_256.png", 256),
]
for rel, n in targets:
    path = os.path.join(out_dir, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    icon.resize((n, n), Image.LANCZOS).save(path, "PNG")
    print(f"  {path}  ({n}×{n})")
PY
  echo "  fnOS fpk 图标已更新（ICON.PNG / ICON_256.PNG / app/ui/images/）"
else
  echo "  ! 跳过 fnOS fpk 图标：当前 python3 没有 Pillow（需要时 pip3 install pillow，或用 PYTHON=... 指定解释器）"
fi

echo "✓ 完成"
