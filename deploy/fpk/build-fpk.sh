#!/bin/bash
# music-robot —— 飞牛 fnOS fpk 一键打包
#
# 用法（在仓库任意位置执行都行）：
#   ./deploy/fpk/build-fpk.sh                       架构按 uname 探测（arm64→arm / x86_64→x86）
#   ARCH=arm ./deploy/fpk/build-fpk.sh              指定目标架构（arm | x86）
#   VERSION=0.2.0 ./deploy/fpk/build-fpk.sh         指定 fpk 版本（默认读 Cargo.toml）
#   FNPACK_BIN=/path/to/fnpack ./deploy/fpk/build-fpk.sh
#
# 产物：deploy/fpk/dist/music-robot-<VERSION>-<ARCH>.fpk
#
# 依赖：
#   - fnpack 1.2.0（官方工具，不是 npm 包）
#     macOS: curl -o /tmp/fnpack https://static2.fnnas.com/fnpack/fnpack-1.2.0-darwin-arm64
#     Linux: 把 darwin-arm64 换成 linux-amd64 / linux-arm64
#   - zig + cargo-zigbuild：Linux 交叉编译，见 deploy/README.md
#
# 与参考项目 media-robot 的差别：music-robot 是单二进制（前端已 embed），
# app/ 里只放一个可执行文件，不需要 Node 运行时、node_modules、也没有符号链接。
set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ROOT="$(CDPATH= cd -- "${SCRIPT_DIR}/../.." && pwd)"
FPK_DIR="${SCRIPT_DIR}"
DIST_DIR="${FPK_DIR}/dist"
# 打包前在这里组装一份临时副本：manifest / 图标 / 脚本都是源码，不能在原地改写
BUILD_DIR="${FPK_DIR}/.build"

cd "${ROOT}"

# ---- 架构：manifest 的 platform 只认 arm | x86 ----
if [ -z "${ARCH:-}" ]; then
    case "$(uname -m)" in
        x86_64|amd64) ARCH=x86 ;;
        aarch64|arm64) ARCH=arm ;;
        *) echo "无法识别的构建架构：$(uname -m)，请显式设置 ARCH=arm 或 ARCH=x86" >&2; exit 1 ;;
    esac
fi
case "${ARCH}" in
    arm) TARGET_FOLDER=linux-arm64; TRIPLE=aarch64-unknown-linux-gnu ;;
    x86) TARGET_FOLDER=linux-amd64; TRIPLE=x86_64-unknown-linux-gnu ;;
    *) echo "ARCH 必须是 arm 或 x86，收到：${ARCH}" >&2; exit 1 ;;
esac

# ---- 版本号：VERSION 环境变量 > Cargo.toml ----
VERSION="${VERSION:-$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)}"
[ -n "${VERSION}" ] || { echo "读不到 Cargo.toml 里的 version" >&2; exit 1; }

# ---- fnpack ----
FNPACK_BIN="${FNPACK_BIN:-fnpack}"
command -v "${FNPACK_BIN}" >/dev/null 2>&1 || {
    echo "找不到 fnpack：${FNPACK_BIN}" >&2
    echo "  macOS: curl -o /tmp/fnpack https://static2.fnnas.com/fnpack/fnpack-1.2.0-darwin-arm64 && chmod +x /tmp/fnpack" >&2
    echo "  然后 FNPACK_BIN=/tmp/fnpack ./deploy/fpk/build-fpk.sh" >&2
    exit 1
}

echo "==> fpk：arch=${ARCH}（${TRIPLE}）version=${VERSION} fnpack=${FNPACK_BIN}"

# ---- 1. 编译 Linux 二进制 ----
# 复用 scripts/package.sh：前端 build → cargo zigbuild（glibc 2.28）→ deploy/<target>/
# 这样 fpk 与 tar.gz 用同一份二进制，不会出现「压缩包能跑、fpk 不能跑」。
echo "==> [1/3] 编译 ${TRIPLE}（glibc ${GLIBC:-2.28}）"
VERSION="${VERSION}" "${ROOT}/scripts/package.sh" "${TARGET_FOLDER}"
BIN="${ROOT}/deploy/${TARGET_FOLDER}/music-robot"
[ -f "${BIN}" ] || { echo "找不到产物：${BIN}" >&2; exit 1; }

# ---- 2. 组装（在 .build/ 里，不改动源码）----
echo "==> [2/3] 组装 ${BUILD_DIR}"
rm -rf "${BUILD_DIR}"
mkdir -p "${BUILD_DIR}/app"
cp -a "${FPK_DIR}/manifest" "${FPK_DIR}/cmd" "${FPK_DIR}/config" "${FPK_DIR}/wizard" \
      "${FPK_DIR}/ICON.PNG" "${FPK_DIR}/ICON_256.PNG" "${BUILD_DIR}/"
cp -a "${FPK_DIR}/app/ui" "${BUILD_DIR}/app/ui"
cp "${BIN}" "${BUILD_DIR}/app/music-robot"
chmod 755 "${BUILD_DIR}/app/music-robot"
chmod +x "${BUILD_DIR}"/cmd/* "${BUILD_DIR}"/wizard/* 2>/dev/null || true

MANIFEST="${BUILD_DIR}/manifest"
# BSD sed（macOS）的 -i 后面必须跟备份后缀；GNU sed 也接受 -i.bak。
sed -i.bak "s/^version[[:space:]]*=.*/version               = ${VERSION}/" "${MANIFEST}"
sed -i.bak "s/^platform[[:space:]]*=.*/platform              = ${ARCH}/" "${MANIFEST}"
sed -i.bak "s/^appname[[:space:]]*=.*/appname               = music-robot/" "${MANIFEST}"
sed -i.bak "s/^desktop_applaunchname[[:space:]]*=.*/desktop_applaunchname = music-robot.Application/" "${MANIFEST}"
sed -i.bak "s/^service_port[[:space:]]*=.*/service_port          = 8080/" "${MANIFEST}"
rm -f "${MANIFEST}.bak"

# 自检：写进去的必须真在文件里（否则会打出一个版本 / 架构不符的包）
grep -q "^version[[:space:]]*=[[:space:]]*${VERSION}$" "${MANIFEST}" || {
    echo "manifest 版本号写入失败：${VERSION}" >&2; exit 1; }
grep -q "^platform[[:space:]]*=[[:space:]]*${ARCH}$" "${MANIFEST}" || {
    echo "manifest platform 写入失败：${ARCH}" >&2; exit 1; }

# ---- 3. fnpack 打包 ----
echo "==> [3/3] fnpack build"
# 不清空 dist/：连续跑 ARCH=arm / ARCH=x86 时两个包都要在（CI 每 job 只产一个，天然无冲突）
mkdir -p "${DIST_DIR}"

(
    cd "${BUILD_DIR}"
    "${FNPACK_BIN}" build -d .
)

FPK_NAME="music-robot-${VERSION}-${ARCH}.fpk"
mv "${BUILD_DIR}/music-robot.fpk" "${DIST_DIR}/${FPK_NAME}"

# 给 CI 用：文件名逻辑只存在这一处（workflow 不再自己拼）
if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "artifact_path=${DIST_DIR}/${FPK_NAME}" >> "${GITHUB_OUTPUT}"
fi

echo ""
echo "======================================================"
echo " fpk 产物：${DIST_DIR}/${FPK_NAME}"
ls -lh "${DIST_DIR}/${FPK_NAME}"
echo "======================================================"
