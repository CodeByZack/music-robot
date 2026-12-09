# progress.md —— 进度与交接

> 一个文件管两件事：**这一轮到哪了**（当面看）和**下个会话怎么接**（隔天看）。
> 不再单独维护交接单——两份必然漂移。

## 当前状态

- **最后更新**：2026-12-09 19:35
- **当前 feature**：feat-016 发布第二段 —— 飞牛 fpk 已完成（2026-12-09），GitHub Actions / 签名未做
- **上一项**：feat-015 本地打包 + 入口 + Logo —— 已完成并提交（2026-12-09）
- **分支**：main，本地领先 origin/main（尚未推送）；feat-015 的改动已提交，fpk 这一轮未提交

## 这一轮做了什么

### 1. docs/ 清理（已完成，未提交）

- 删掉 5 篇：`handoff.md`（754 行）、`ui-plan-2026-11.md`、`expo-rn-ui-libs-research.md`、
  `e2e-flows.md`、`scrape-worklog-2026-11.md`
- `music-server-architecture.excalidraw` 从仓库根移进 `docs/`（内容未动）
- 修了 15 处指向已删文档的死链
- 顺手把 README 里 fixtures 的体积从 65M 改成实测的 86M

### 2. 状态纠正（feat-008）

`feature_list.json` 说 provider 插件没接入、fetch 恒 503 —— 实际早就接通了：
`routes/mod.rs:278` 注册的是 `fetch::start_fetch`，`routes/fetch.rs` 有完整候选流程，
注册表有独立的 `providers` / `PROVIDER_DIR`。已把 feat-008 改成 done 并换掉描述与 evidence。

### 3. harness 重建

按 `harness-creator` 技能重写，四件都在 `harness/` 下（`AGENTS.md` 留在仓库根）：

- `AGENTS.md`：仓库地图 + 启动路径 + 验证命令 + 完成定义
- `harness/feature_list.json`：13 个 feature 的真实状态
- `harness/progress.md`：本文件
- `harness/init.sh`：唯一验证入口

自查：`validate-harness.mjs` 给 60/100 → 挪目录后重新运行，分数会变化。脚本只认英文关键词
（`scripts/lib/harness-utils.mjs:232-263`）且只在仓库根找文件，中文 harness + 子目录会被误判，
**分数不作数**。

### 4. 发布工程（feat-015，已完成，2026-12-09 提交）

- `Makefile`：dev / icons / build / release / package / package-linux / package-linux-amd64|arm64 / package-macos / check / clean
- `scripts/dev.sh`：后端 + Vite 一起起，trap 收尾
- `scripts/package.sh`：前端 build → `cargo zigbuild`（glibc 2.28）→ 组装 `deploy/<target>/` → SHA256SUMS → tar.gz
- `scripts/icons.sh`：由 `assets/logo.svg` 生成 PWA 四个尺寸（rsvg-convert 优先，macOS 退 qlmanage）
- `assets/logo.svg`：占位 logo（机器人机头 + 播放三角）；换真 logo 只改这一个文件再 `make icons`
- `deploy/README.md` 入库；`.gitignore` 忽略 `/deploy/*` 但保留说明
- 追加 `make release`（本机 release 二进制）；`deploy/README.md` 补齐命令、目录与 tar 的关系、glibc/版本覆盖、zig 安装踩坑、升级时保留 data/ 的提醒
- 移除包内 `start.sh`（用户要求：二进制直接跑即可）；数据目录默认回到 `~/.local/share/music-robot`，包内 README 给了显式 `MR_DATA_DIR` 的写法
- 新增 macOS 产物：`make package-macos` 出 `deploy/darwin-universal/`（lipo 合 arm64 + x86_64，
  16M / 压缩 7M），实测能直接跑并返回 healthz
- 打包命令按平台分组：`package`（全平台 3 个）/ `package-linux` / `package-linux-amd64|arm64` /
  `package-macos` / `package-windows`（明确失败并指向 feat-017）；`make` 输出分「开发 / 打包」两段
- Windows 尝试交叉编译失败（28 个错误，12 个文件 139 处 Unix 专属调用）→ 记成 feat-017，不是打包问题

### 5. 飞牛 fpk 打包（feat-016 第一段，2026-12-09）

照同作者的 media-robot 的 `deploy/fpk/` 做的，结构一致：manifest / ICON / config /
cmd / wizard / app/ui / build-fpk.sh。差别是 music-robot 是**单二进制**：打包时只放一个
`music-robot`，没有 Node 运行时 / node_modules，也没有 media-robot 踩过的
「fnpack 把符号链接改写成死链 → 安装报 10234」问题。

- `deploy/fpk/build-fpk.sh`：复用 `scripts/package.sh`（同一份 zigbuild 二进制）→ 在 `.build/`
  里组装临时副本（**源码不动**）→ 改写副本 manifest 的 version/platform → `fnpack build` →
  `dist/music-robot-<version>-<arch>.fpk`
- 数据：`MR_DATA_DIR=${TRIM_PKGVAR}`；曲库种子 = `TRIM_DATA_SHARE_PATHS` 第一个
  （`config/resource` 声明 `music-robot/music`），之后以数据库为准
- `cmd/main`：start / stop / status + PID 文件 + 启动 1 秒存活检查（起不来就让 start 失败）
- 图标：`make icons` 现在也生成 fnOS 的 64 / 256 圆角图标（Pillow；没装时跳过并提示）
- `make package-fpk`；`.gitignore` 改成只忽略 `deploy/{linux-*,darwin-*}`、`*.tar.gz`、
  `deploy/fpk/dist/`、`deploy/fpk/.build/`
- 入口：`app/ui/config` 用 `type=url`（浏览器新标签页打开，不塞进飞牛桌面 iframe），
  重新打包后两个 fpk 里都核对过
- 文档：`deploy/fpk/README.md`（结构、fnpack 安装与版本钉子、数据目录、升级）

### 6. 扫描进度跨页面丢失（feat-018，2026-12-09）

- **现象**：点「开始扫描」→ 切到别的页面 → 切回来进度没了；再点一次就弹
  409「已有扫描任务正在运行（batch_id=…）」
- **原因**：进度只存在组件的 `useState` 里，路由切换组件卸载就丢了；后端单例锁
  仍然挡着，所以重复触发只能报错
- **修法**：`useJobPoll(kind)` 挂载时从 `GET /api/jobs` 找同类 running 任务接管
  （batch_id + 实时计数都在），并提供 `resume()` 给 409 的 catch 用；刮削页是同一个
  毛病，一起修了
- **证据**：`pnpm -C apps/web typecheck` 通过；临时库 + 300 个 wav 实测
  `POST /api/scan` 后 `GET /api/jobs` 立刻返回 running scan，重复触发返回 409 +
  `details.batch_id`。UI 未手动点（本机没起实例），e2e 未跑（阶段策略）

### 7. 品牌标换成 App 图标（2026-12-09）

- 侧边栏品牌位和登录页原来用 lucide 的 `MusicIcon`（音符）；用户要求换成飞牛桌面上那个「小电视」App 图标
- 改成 `<img src="/icon-192.png">`（由 `assets/logo.svg` 经 `make icons` 生成，与飞牛桌面 / 浏览器标签页同源），外层圆角容器裁切
- 证据：`pnpm -C apps/web typecheck` 与 `./harness/init.sh --quick` 通过；构建后的
  `apps/web/dist` 里能查到 `icon-192.png` 引用；UI 未手动点（本机未起实例）

### 8. 曲目行菜单点击误触播放（feat-019，2026-12-09）

- **现象**：点行尾「⋯」→「编辑歌曲信息」，歌会先开始播
- **原因**：每行 `<tr onClick>` 就是「播放」；菜单面板虽然 portal 到 body，React 合成事件
  仍按组件树冒泡，菜单项的 click 传到了 `<tr>`。trigger 早就 `stopPropagation` 了，菜单项这半漏了
- **修法**：`components/ui/dropdown-menu.tsx` 新增 `stopRowClick`；`Menu.Item` 和
  `Menu.LinkItem`（含 render 出来的 `Link`）点击都拦掉
- **证据**：`pnpm -C apps/web typecheck` 与 `./harness/init.sh --quick` 通过；UI 未手动点、
  e2e 未跑（阶段策略）

## 改了哪些文件

- **删除**：`docs/{handoff,e2e-flows,expo-rn-ui-libs-research,scrape-worklog-2026-11,ui-plan-2026-11}.md`
- **移动**：`music-server-architecture.excalidraw` → `docs/`
- **新建**：`AGENTS.md`（重写）、`harness/{init.sh,feature_list.json,progress.md}`
- **新增（本轮）**：`deploy/fpk/`（manifest / cmd / config / wizard / app/ui / build-fpk.sh / README）、
  `Makefile` 的 `package-fpk`、`.gitignore` 的 fpk 产物规则
- **改引用**：`README.md`、`apps/web/README.md`、`apps/web/e2e/flow-01-onboarding.spec.ts`、
  `tests/{apev2,wav,plugin_e2e}.rs`、`src/tag/read/id3v2.rs`
- **三份架构文档**：`src/ARCHITECTURE.md`、`apps/web/ARCHITECTURE.md`、`packages/core/ARCHITECTURE.md`
  —— 每份含文件地图、依赖方向、不能破的几条、改之前读什么。
  （中途试过按子目录放 6 份 `CONSTRAINTS.md`，用户否掉：粒度太碎，已删）
- **顺手修了 `src/db/mod.rs` 的两条过时注释**：它说「版本化迁移 / 10 张表」，
  实际是「直接建最新结构（2026-11-15 删掉迁移）/ 14 张表」

## 验证情况（诚实记录）

| 检查 | 命令 | 结果 |
|---|---|---|
| 基线（编译 + 类型检查） | `./harness/init.sh --quick` | ✅ 通过，cargo build 0.13s，tsc 无错 |
| 基线复跑（2026-12-09） | `./harness/init.sh --quick` | ✅ 通过，cargo build 4.69s，tsc 无错 |
| 服务冒烟（2026-12-09） | 临时 `MR_DATA_DIR` 起 `serve` + `GET /healthz` | ✅ 200 `{"status":"ok"}`，SIGTERM 优雅关闭 |
| 打包产物冒烟（2026-12-09） | `deploy/darwin-universal/music-robot --version` | ✅ `music-robot 0.1.0` |
| fpk 打包（2026-12-09） | `FNPACK_BIN=/tmp/fnpack ./deploy/fpk/build-fpk.sh` 与 `ARCH=x86 …` | ✅ 出 `dist/music-robot-0.1.0-{arm,x86}.fpk`（3.5M / 3.7M） |
| fpk 内容核对（2026-12-09） | 解包 `.fpk` → `app.tgz` → `file app/music-robot` | ✅ platform=arm/x86 对得上；ELF aarch64 / x86-64；ICON 64/256；cmd 可执行 |
| fpk 生命周期（2026-12-09） | 用 stub 二进制跑 `cmd/main start/status/stop` | ✅ 退出码 0/0/0，停止后 status=3；serve 参数与 MR_DATA_DIR / MR_MUSIC_DIR 正确 |
| `make package-fpk`（2026-12-09） | `ARCH=x86 FNPACK_BIN=/tmp/fnpack make package-fpk` | ✅ 出 x86 fpk |
| 进度接管（2026-12-09） | `pnpm -C apps/web typecheck` + 临时库 API 实测 | ✅ 类型检查通过；`/api/jobs` 能查到 running scan；UI 未手动点 |
| 品牌标（2026-12-09） | `pnpm -C apps/web typecheck`、`./harness/init.sh --quick` | ✅ 通过；`apps/web/dist` 内含 icon-192.png |
| 菜单误触播放（2026-12-09） | `pnpm -C apps/web typecheck`、`./harness/init.sh --quick` | ✅ 通过；UI 未手动点、e2e 未跑 |
| markdown 内链 | 遍历 6 个 md 的相对链接 | ✅ 0 悬空 |
| Rust 测试 | `timeout 900 cargo test` | ⚠️ **本轮未跑** |
| e2e | `npx playwright test` | ⚠️ 按规矩**不主动跑** |

## 决策与风险

- **删 `handoff.md` 的代价**：刻意偏差清单（§6.2 / §6.4）和 fixtures 重建配方（§8.3）
  现在只在 git 历史里。`git show <commit>:docs/handoff.md` 可取回。
- **`tmp/` 是双重身份**：`.env` 里 `MR_DATA_DIR="./tmp"`，运行库 / 日志 / 密钥都在里面，
  同时还有 578 个排查草稿。清目录会连库一起删 —— 待议，未动。
- **fixtures/ 不入库**：新克隆上 7 个 Rust 测试文件会 panic，第一次 `cargo test` 必然红（feat-012）。
- **交接单已合并进本文件**：`session-handoff.md` 与这里 70% 重复，两份必然漂移，已删除。

## 下个会话从这里开始

1. 读 `AGENTS.md`
2. 读 `harness/feature_list.json` 与本文件
3. `./harness/init.sh --quick` 确认基线

## 待办

**阶段策略**：功能优先，只跑 `init.sh --quick`；测试统一压到 feat-014（功能冻结后）。

1. **feat-010**（建议下一个）：文件整理（按标签重命名 / 移动）—— README 里唯一用户可见的缺口
2. **feat-012**：fixtures 缺文件时跳过而不是 panic；3 个 WAV 收进仓库；重建配方不依赖 /vol1
3. **feat-016**：fpk 已完成，剩 GitHub Actions 双架构构建 + tag 触发 Release、fpk 应用签名
   （签名要飞牛开发者证书，上架应用中心才需要）
4. **feat-014**：功能冻结后统一补测试（含 e2e）

## 多 agent 扩展点（现在不需要，真并行时再改）

- `feature_list.json` 每个 feature 加 `owner`（哪个 agent）和 `files`（会碰哪些文件）
- 本日志改成**追加式**：一条带 agent 名 + 时间，不覆盖前一条
- 并行时分 `git worktree`；同一时间不许两个 agent 改同一批文件
