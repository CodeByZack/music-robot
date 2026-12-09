#!/usr/bin/env bash
# 打发布产物：deploy/<target>/ + tar.gz + SHA256SUMS
#
#   ./scripts/package.sh all            全平台：linux-amd64 + linux-arm64 + macOS 通用
#   ./scripts/package.sh linux          只打两个 linux 架构
#   ./scripts/package.sh linux-amd64    只打 linux x86_64
#   ./scripts/package.sh linux-arm64    只打 linux aarch64
#   ./scripts/package.sh macos          只打 macOS 通用二进制（arm64 + x86_64）
#
# 版本号来源：Cargo.toml 的 version（可用 VERSION= 覆盖）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

WHICH="${1:-both}"
VERSION="${VERSION:-$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)}"
GLIBC="${GLIBC:-2.28}"

case "$WHICH" in
  linux-amd64|amd64) FOLDERS=(linux-amd64) ;;
  linux-arm64|arm64) FOLDERS=(linux-arm64) ;;
  linux|both)        FOLDERS=(linux-amd64 linux-arm64) ;;
  macos)             FOLDERS=(darwin-universal) ;;
  all)               FOLDERS=(linux-amd64 linux-arm64 darwin-universal) ;;
  *) echo "用法: $0 [linux|linux-amd64|linux-arm64|macos|all]" >&2; exit 2 ;;
esac

triple_for() {
  case "$1" in
    linux-amd64)  echo "x86_64-unknown-linux-gnu" ;;
    linux-arm64)  echo "aarch64-unknown-linux-gnu" ;;
    darwin-arm64) echo "aarch64-apple-darwin" ;;
  esac
}

need() { command -v "$1" >/dev/null 2>&1 || { echo "缺少 $1：$2" >&2; exit 1; }; }
need cargo "装 rustup"
need pnpm  "npm i -g pnpm"
need tar  "系统自带"

needs_linux=0
for f in "${FOLDERS[@]}"; do case "$f" in linux-*) needs_linux=1 ;; esac; done
if [ "$needs_linux" = 1 ]; then
  need zig "brew install zig"
  command -v cargo-zigbuild >/dev/null 2>&1 || {
    echo "缺少 cargo-zigbuild：cargo install cargo-zigbuild" >&2; exit 1; }
fi

echo "== 1/4 前端构建（dist 会嵌进二进制）"
pnpm -C apps/web build

mkdir -p deploy

for folder in "${FOLDERS[@]}"; do
  triple="$(triple_for "$folder")"
  echo ""
  case "$folder" in
    linux-*)
      echo "== 2/4 编译 ${triple}（glibc ${GLIBC}）"
      cargo zigbuild --release --target "${triple}.${GLIBC}"
      src="target/${triple}/release/music-robot" ;;
    darwin-universal)
      echo "== 2/4 编译 macOS 双架构（最低 ${MACOS_MIN:-12.0}）"
      for t in aarch64-apple-darwin x86_64-apple-darwin; do
        MACOSX_DEPLOYMENT_TARGET="${MACOS_MIN:-12.0}" cargo build --release --target "$t"
      done
      src="target/music-robot-universal"
      lipo -create -output "$src" \
        target/aarch64-apple-darwin/release/music-robot \
        target/x86_64-apple-darwin/release/music-robot
      strip -x "$src" 2>/dev/null || true ;;
  esac
  [ -f "$src" ] || { echo "找不到产物：$src" >&2; exit 1; }

  echo "== 3/4 组装 deploy/$folder"
  out="deploy/$folder"
  rm -rf "$out"
  mkdir -p "$out"
  cp "$src" "$out/music-robot"
  chmod 755 "$out/music-robot"
  cp env.example "$out/env.example"
  cp LICENSE-MIT LICENSE-APACHE "$out/"

  {
    echo "# music-robot ${VERSION} · ${folder}"
    cat <<'README'

单二进制自托管音乐服务器（前端已内嵌，不需要 Node）。

## 跑起来

```sh
# 数据默认落在 ~/.local/share/music-robot；想放包旁边就显式指定
MR_DATA_DIR=./data ./music-robot serve --host 0.0.0.0 --port 8080
```

首次打开 http://<本机IP>:8080 会让你创建管理员账号。

## 目录与变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `MR_DATA_DIR` | `~/.local/share/music-robot` | 库、封面、日志、插件、jwt 密钥 |
| `MR_MUSIC_DIR` | 无 | 首次启动的曲库种子（之后以设置页为准） |
| `MR_JWT_SECRET` | 自动生成 | 登录令牌签名密钥 |

其余配置见 `env.example`（复制成 `.env` 即生效，读的是**执行目录**及父目录）与 `music-robot serve --help`。

## 可选依赖

- **ffmpeg / ffprobe**：只有「按需转码」和 ffprobe 双通道需要。不装也能跑，
  原生支持的格式播放不受影响。

## 校验

```sh
shasum -a 256 -c SHA256SUMS
```
README
  } > "$out/README.md"

  if [ "$folder" = "darwin-universal" ]; then
    cat >> "$out/README.md" <<'MAC'
## macOS 说明

- 产物**未签名**：首次运行可能被 Gatekeeper 拦。右键 →「打开」，或
  `xattr -d com.apple.quarantine ./music-robot`
- 部署目标 macOS 12+；通用二进制（Apple Silicon + Intel 都能跑）
MAC
  fi
  chmod 644 "$out/README.md"

  echo "== 4/4 校验和 + 压缩"
  ( cd "$out" && shasum -a 256 music-robot env.example README.md > SHA256SUMS )
  tar czf "deploy/music-robot-${VERSION}-${folder}.tar.gz" -C deploy "$folder"
  echo "✓ deploy/${folder}（$(du -sh "$out" | cut -f1)）"
  echo "✓ deploy/music-robot-${VERSION}-${folder}.tar.gz"
done

echo ""
echo "完成。产物："
ls -lh deploy/*.tar.gz 2>/dev/null | awk '{print "  " $9 "  " $5}'
