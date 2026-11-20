#!/usr/bin/env bash
# E2E 专用的隔离后端：临时数据目录 + 临时曲库，**绝不碰本机的 tmp/ 与 data/**。
#
# 由 playwright.config.ts 的 webServer 自动拉起，测完 Playwright 会杀掉它。
# 目录留在 /tmp 里不删 —— 失败时可以直接去看当时的数据库和曲库。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${E2E_API_PORT:-18080}"
BASE="http://127.0.0.1:$PORT"
WORK="$(mktemp -d /tmp/mr-e2e-XXXXXX)"

mkdir -p "$WORK/music" "$WORK/covers"

# 插件目录：`plugins/<kind>/`（2026-11-20 起按类型分目录）；单文件插件直接放里面。
# 这里把仓库自带的假插件（不联网、confidence 固定 0.95）拷进去 ——
# 用真插件的话刮削那条会去打 QQ / 网易云 / 酷狗：慢、会抖、CI 里必然翻车。
mkdir -p "$WORK/plugins/scraper" "$WORK/plugins/provider"
for f in "$ROOT"/plugins/examples/*.js; do
  [ -f "$f" ] || continue
  base="$(basename "$f")"
  case "$base" in
    *provider*) cp "$f" "$WORK/plugins/provider/$base" ;;
    *) cp "$f" "$WORK/plugins/scraper/$base" ;;
  esac
done

# 拷两三首样本当曲库（fixtures 是只读夹具，只拷不改）。
for f in "老男孩-筷子兄弟.mp3" "华夏传说 - 凤凰传奇.mp3"; do
  [ -f "$ROOT/fixtures/$f" ] && cp "$ROOT/fixtures/$f" "$WORK/music/"
done

echo "E2E 隔离目录: $WORK" >&2

# 把「供测试用的音乐目录」写到固定位置，让用例能读到它。
# 用例会像真用户一样，**在设置页把这条路径加进去** —— 而不是靠 MR_MUSIC_DIR 预埋。
# 这样既符合真实流程，也顺带覆盖了 PUT /api/library/roots 的成功路径。
printf '%s' "$WORK/music" > /tmp/mr-e2e-library-path

# ⚠️ **不要在这里预建用户**。
#
# 这个库刻意留空 —— 「首次开张」那条用例就是要走真实的注册流程
# （登录页显示「首次使用？创建管理员」→ 建号 → 自动登录）。
# 预建用户会把注册入口关掉，那条用例就没东西可测了。
#
# 其它用例需要登录态的话，在各自的 beforeAll 里走同一个注册入口。

# ⚠️ 注释不能夹在 `exec env \` 的续行里：反斜杠换行后 `#` 会把整行截断，
#    结果 `env` 没有命令参数，只打印一遍环境变量就退出（实测踩过）。
# ⚠️ **不传 MR_MUSIC_DIR**：那是给 Docker/NAS 部署用的种子。
# 传了的话，设置页一进来就有个「不是你填的」路径 —— 正是用户反馈的那个困惑。
# 测试要让用户从零开始加路径（流程 1 就是这么做的）。
# ⚠️ **必须在临时目录里启动**。
#
# 后端会自动读「当前目录的 .env」，而仓库根的 .env 里可能带库根种子。
# 那会绕过我们「不预埋库根」的意图：设置页一进来就又有一条「不是你填的」路径，
# 而且 ./fixtures 是相对路径，CWD 一变就解析不到（日志里那条「曲库根不存在」）。
# 换到 $WORK 启动，那里没有 .env，库根就是真的空的。
cd "$WORK"

exec env \
  MR_DATA_DIR="$WORK" \
  MR_JWT_SECRET=e2e-secret \
  MR_LOG_LEVEL=warn \
  "$ROOT/target/debug/music-robot" serve --host 127.0.0.1 --port "$PORT"