#!/usr/bin/env bash
# music-robot 统一入口：新会话 / 新机器从这里确认环境是好的。
#
#   ./harness/init.sh           全量（功能冻结后再跑）：编译 + Rust 测试 + 前端类型检查
#   ./harness/init.sh --quick   只编译 + 前端类型检查（日常）
#
# 不跑 e2e（AGENTS.md 第 5 条：只有用户要求时才跑）。
set -euo pipefail
# 脚本在 harness/ 下，但所有命令都在仓库根跑
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

QUICK=0
[ "${1:-}" = "--quick" ] && QUICK=1

step() { echo ""; echo "== $*"; }
die()  { echo "✗ $*" >&2; exit 1; }

# ── 1. 工具链 ─────────────────────────────────────────────
step "工具链"
for bin in cargo rustc node pnpm; do
  command -v "$bin" >/dev/null 2>&1 || die "缺少 $bin，先装工具链"
done
echo "cargo $(cargo --version | awk '{print $2}')  node $(node --version)  pnpm $(pnpm --version)"

# cargo 必须套超时（规则 2）
TO=""
if command -v timeout  >/dev/null 2>&1; then TO=timeout
elif command -v gtimeout >/dev/null 2>&1; then TO=gtimeout
else echo "! 没找到 timeout / gtimeout，cargo 这次不设上限"
fi
run_cargo() {
  local secs="$1"; shift
  if [ -n "$TO" ]; then "$TO" "$secs" cargo "$@"; else cargo "$@"; fi
}

# ── 2. 测试素材 ───────────────────────────────────────────
step "测试素材 fixtures/"
if [ -f "fixtures/华夏传说 - 凤凰传奇.mp3" ]; then
  echo "✓ $(du -sh fixtures | cut -f1)"
else
  echo "! fixtures/ 不完整 —— 7 个 Rust 测试会直接失败"
  echo "  重建配方在 git 历史：git show <commit>:docs/handoff.md §8.3"
  echo "  （feat-012 就是修这个）"
fi

# ── 3. 前端依赖 ───────────────────────────────────────────
step "前端依赖"
if [ -d node_modules ] && [ -d apps/web/node_modules ] && [ -d apps/mobile/node_modules ]; then
  echo "✓ 已安装"
else
  echo "→ pnpm install --frozen-lockfile（只按 lockfile 装，不改版本）"
  pnpm install --frozen-lockfile
fi

# ── 4. 后端编译 ───────────────────────────────────────────
step "后端编译"
run_cargo 600 build

# ── 5. Rust 测试 ──────────────────────────────────────────
if [ "$QUICK" -eq 1 ]; then
  echo ""
  echo "（--quick：跳过 cargo test）"
else
  step "Rust 测试"
  run_cargo 900 test
fi

# ── 6. 前端类型检查 ───────────────────────────────────────
step "前端类型检查"
pnpm -C apps/web typecheck
if [ -d apps/mobile ]; then
  pnpm -C apps/mobile typecheck
fi

echo ""
if [ "$QUICK" -eq 1 ]; then
  echo "✓ 基线通过（编译 + 类型检查；cargo test 与 e2e 未跑）"
else
  echo "✓ 基线通过（e2e 未跑）"
fi
