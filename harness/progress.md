# progress.md —— 进度与交接

> 一个文件管两件事：**这一轮到哪了**（当面看）和**下个会话怎么接**（隔天看）。
> 不再单独维护交接单——两份必然漂移。

## 当前状态

- **最后更新**：2026-12-10 09:20
- **当前 feature**：feat-020 移动端 v1 —— 已 done：11 屏接真 API，iPhone 16 Pro 模拟器
  构建 / 启动 / 首页 / 播放页通过；锁屏与后台播放仍未手动验
- **上一项**：feat-015 本地打包 + 入口 + Logo —— 已完成并提交（2026-12-09）
- **分支**：main，本地领先 origin/main（尚未推送）；fpk 与移动端这一轮都未提交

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

### 9. 移动端页面设计（feat-020，2026-12-09）

- 结论：手机是**消费端**，4 Tab（首页 / 曲库 / 搜索 / 我的）+ 全屏播放页 + 队列 Sheet；
  管理 / 扫描 / 刮削 / 标签编辑留在 PC；点歌 v1 不做
- 交付：`docs/mobile-design.md`（11 屏规格、令牌、组件、Expo 路由映射）+
  `docs/mobile-prototype/`（零依赖可交互原型：index.html + app.css + app.js）
- 视觉沿用 Web 暗色令牌（oklch 同值）、Geist + PingFang、lucide 图标；触控 ≥44、安全区 47/34
- 截图：`render-shots.mjs` 用本机 Chrome DevTools Protocol 固定 390×844 @2x，
  出 19 张 + 1 张总览（`shots/00-overview.png`）；没装 Playwright / 浏览器内核
- 交互自测：无头 Chrome 点 14 条链路（首页→播放→返回→切 Tab→歌手→专辑→歌单→队列→搜索→歌词展开/收起）全过
- 歌词交互（2026-12-09 追加）：点封面 / 右下角「歌词」/ 底部「词」→ 歌词在 320×320 舞台内展开并
  盖住封面（180ms 淡入 + 8px 上移），标题与控制区不动
- 歌词视觉（2026-12-09 二次调整，用户说「不该有个框」）：去掉卡片底色/圆角/边框，直接铺在页面底上；
  上下用 mask 渐隐，当前行白 + 650 字重，其余 57% 灰；收起改成右上角箭头（底部「词」仍可切换）
- 原缺口已处理：token 24h 无 refresh → 本轮补了 `POST /api/auth/refresh` + 移动端 401 重试；
  原型只表达版式/状态，真机字体与安全区仍需实现时校对

### 10. 移动端 Expo 实现（feat-020，2026-12-09 继续）

- 设计已批准；按计划建 `apps/mobile`（Expo SDK 58 / RN 0.88 / Expo Router / StyleSheet，不用 NativeWind）
- 11 条路由全部落地：连接、首页、曲库（歌曲/专辑/歌手）、专辑、歌手、搜索、播放页、队列、歌单列表/详情、收藏历史、我的
- 后端补 `POST /api/auth/refresh`（有效令牌换新令牌）+ `auth::tests::refresh_issues_token_for_logged_in_user_only` 通过；core 加 `auth.refresh`
- 播放器：core QueueState 为真源，AudioPlaylist 负责出声；封面/流媒体带 Authorization；锁屏封面下载到 cache；
  队列快照持久化，冷启动恢复暂停态；历史 >1s 才记
- 歌词：LRC 解析 + 当前行高亮/居中；纯文本降级；无歌词不切舞台（toast「这首歌没有歌词」）
- 环境：`.env.local` 默认 `http://127.0.0.1:8080`，本地临时库 3 首（root/password123），NAS 只读验证另做
- 已验证：`pnpm -C apps/mobile typecheck`、`npx expo export --platform ios/web`、Playwright 登录→首页→曲库→专辑→播放页→
  搜索→我的；无嵌套 button 警告，无 JS 运行时错误；封面 404 是因为 fixtures 本身没有内嵌封面
- 首页对齐原型（2026-12-10）：问候去掉用户名、统计恢复“共 N 首歌曲 · 听过 M 次”；
  「最近播放」常驻（空态给去曲库入口）、「我的歌单」改回 104 横滑卡；Tab 聚焦时重拉历史 / 歌单。
- 已完成：iOS 原生构建 `Build Succeeded`，iPhone 16 Pro 模拟器实际启动；登录页、首页真实封面、
  播放页截图在 `apps/mobile/screenshots/ios/`；播放中实际看到 0:08/3:36 与暂停键。
  为锁屏的 Mac 临时加过 `__DEV__` 自动登录 / 自动播放钩子，截图后已删除。
- 全 App 页面标准调研（2026-12-12）：新增 docs/music-app-standards/（5 个 App 官方截图 +
  全局壳 + 9 页标准 + 系统规则 + 差距清单）。先定页面骨架，不先改样式。
- 播放页布局调研（2026-12-11）：新增 docs/player-layout-research/（App Store 参考截图 +
  A Gallery / B Vinyl / C Immersive 三个方向 + 对比总览图）；等用户选方向后再改布局，先不动细节。
- 播放页二次排版（2026-12-10）：去掉歌词右上角箭头，点击歌词任意空白/文字处切换；
  拖动滚动不会误触（touch 位移 >12px 或 onScrollBeginDrag 即忽略）。歌曲信息压成两行：
  标题 + 收藏心 + 格式胶囊 / 歌手 · 专辑；删掉最下面单独的心/更多行，控件贴底。
- 播放页重做（2026-12-10）：全屏 card（不再 iOS sheet）；封面高度模糊作整页背景；
  去掉封面「歌词」pill 和底部歌词按钮，点封面进歌词、右上角箭头退出；底部用
  space-between 排满；歌词移除圆角框 / 渐隐遮罩，直接铺在模糊背景上。
  歌词解析补 `timed_lyrics` 为空时回退解析 `lyrics` 里的 LRC，过滤作词/作曲等制作名单，
  当前行高亮 + 自动滚动；现在不再把 `[00:14.71]` 原样显示。
- 播放全部双声修复（2026-12-10）：用户点专辑「播放全部」出现两首同时播。根因是
  expo-audio 的 `AudioPlaylist.destroy()` 只从原生 registry 移除，**不会 pause AVPlayer**；
  重建队列时旧 playlist 还在出声。现在 `buildPlaylist` / 清空 / 卸载前统一
  `pause() → destroy()`，并给 status / trackChanged 监听加「只认当前 playlist」的 guard，
  旧 playlist 的迟到事件不会回写 UI / 历史。
- 下一首不同步修复（2026-12-10）：用户反馈点下一首 UI 已切但旧曲还在放。原生
  `AudioPlaylist.skipTo(index)` 会重建 items，但在播放中偶发旧 item 继续出声；改为
  `pause() → 原生 next() → play()`，并用 `playlist.playing`（原生状态）决定是否恢复播放，
  不再用 React 的 `playing` 闭包判断。上一首 / 点队列仍用 skipTo，但同样先 pause 再 play。
- 「最近播放」为空修复（2026-12-10）：历史只在切歌 / 卸载时 flush；用户一首首点歌、
  或点专辑「播放全部」时直接替换队列，没有 flush 上一首，所以后端 history 恒 0。
  现在 `playList`（所有点歌 / 播放全部入口）在替换队列前先 flush；实测 NAS 上
  `/api/history` 出现 `给你们 / 4000ms`，首页显示「听过 1 次」和最近播放卡。
- 模拟器“连不上服务器”排查（2026-12-10）：不是页面缺失，是测试会话仍指向
  `http://127.0.0.1:8080`（验证用临时库，已停）；NAS `192.168.6.194:8080` healthz 正常。
  已清掉模拟器测试会话并把连接页默认地址改回 NAS；另加“我的 → 服务器 → 切换”，
  不用先退出登录才能换地址。
- 未完成：锁屏控制、后台播放、真实键盘输入登录未手动验；Android 未构建；e2e 未跑（阶段策略）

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
| 移动端原型截图（2026-12-09） | `node docs/mobile-prototype/render-shots.mjs` | ✅ 19 张 780×1688 + 总览；无头 Chrome CDP |
| 移动端点击链路（2026-12-09） | 无头 Chrome 点 14 条路径并断言 hash/内容 | ✅ 14/14 通过（含歌词展开/收起）；未在真机 / Expo 验证 |
| 移动端类型检查（2026-12-09） | `pnpm -C apps/mobile typecheck` | ✅ 通过（typedRoutes 动态路径已收口） |
| 移动端 JS bundle（2026-12-09） | `npx expo export --platform ios` / `web` | ✅ iOS 5.5MB hbc；web 1.1MB entry |
| 移动端 Web 点测（2026-12-09） | Playwright 390×844 登录→首页→曲库→专辑→播放页→队列→搜索→我的 | ✅ 数据与布局正常；无 JS 运行时错误；截图在 `apps/mobile/screenshots/web/` |
| 后端 refresh（2026-12-09） | `cargo test refresh_issues_token` | ✅ 1 passed；本地 serve 实测 200、旧 token 仍可用、匿名 401 |
| iOS 原生构建（2026-12-10） | `npx expo run:ios --device 'iPhone 16 Pro'` | ✅ **Build Succeeded**；iPhone 16 Pro (iOS 18.3) 启动，登录页 / 首页真实封面 / 播放页截图在 `apps/mobile/screenshots/ios/`；播放中观察到 0:08/3:36 与暂停键 |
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
4. **feat-020 剩余验证**：锁屏控制 / 后台播放 / 真实键盘输入登录 / Android 构建；
   iOS 已构建通过。若 `ios/` 被清过，先 `npx expo prebuild --platform ios`（**会清空 ios/**）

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

---

## 2026-12-10 · 插件运行时依赖（worktree `fix-web-bug`）

**起因**：NAS 上点「搜索下载」报 `yt-dlp: 借 worker 失败（启动插件进程失败：No such file or directory (os error 2)）`。
根因不是 yt-dlp，是插件清单从 `.js` 推出的 `["node", …]` 里 **node 不在服务进程的 PATH 上**：
飞牛把运行时只装在 `/var/apps/nodejs_v24/target/bin`，全家都不进系统 PATH。

**做法**（对齐同作者 media-robot 的 fpk）：

1. `deploy/fpk/manifest` 加 `install_dep_apps = nodejs_v24` —— 安装时由飞牛自动拉 Node 24 运行时；
   `desc` 同步改成「内置插件需要 Node.js 运行时，安装时自动拉取」（原来写的是「不依赖 Node」）。
2. `deploy/fpk/cmd/main` 的 `start_app()` 里用 `/var/apps/nodejs_v*/target/bin` **glob** 兜底注入 PATH
   （不写死 v24，飞牛换版本不用改）；没有 node 时 PATH 原样不动。
3. 插件入口**只收 `.js`**：`registry` 扫描 / `find_entry` / 上传白名单 / 前端上传框都收口，
   非 `.js` 进 `skipped` 并写清原因；`plugins/examples/example.{py,sh}` 删除，e2e 只留 node 那条。

**验证（实际跑过的命令）**

| 检查 | 命令 | 结果 |
|---|---|---|
| 基线 | `./harness/init.sh --quick` | ✅ 编译 4.51s + `tsc --noEmit` 通过（改动后又跑了一遍） |
| 测试编译 | `cargo test --no-run --quiet` | ✅ 通过 |
| 插件单测 | `cargo test --quiet --lib plugin::` | ✅ 141 passed / 1 ignored |
| 插件 e2e | `cargo test --quiet --test plugin_e2e` | ✅ 2 passed（node 端到端 + musicbrainz 离线自检） |
| 启动脚本语法 | `bash -n deploy/fpk/cmd/main` | ✅ 通过 |
| PATH 注入逻辑 | 用 `/tmp/fake_nodejs` 模拟 `/var/apps` glob | ✅ 有 node → 前置到 PATH 首位；无 node → PATH 不变 |
| 服务冒烟 | 重启 `scripts/dev.sh` 后 `GET /healthz` | ✅ 200，6 个插件全加载、`skipped_count` 0 |

**没做 / 下一棒**

- **没打 fpk**（要走 zigbuild 交叉编译整条链），也**没在真 NAS 上装过**；`install_dep_apps` 字段的正确性依据是
  media-robot 的同名 manifest（同 fnOS、同 fnpack）。下次出包要实测一次「安装即带 Node 24」。
- 全量 `cargo test` 未跑（阶段策略）；e2e（Playwright）未跑。
- 分支 `fix-web-bug` 未合并：合并时 `harness/feature_list.json` / 本文件会和主工作区的移动端改动冲突，手写一次即可。


## 2026-12-10 · 封面每次刷新都重新加载（worktree `fix-web-bug`）

**现象**：NAS 上每次刷新，所有封面都重新加载。

**根因**：`GET /api/songs/{id}/cover` 有四条来源，其中「这首歌在 `song_covers` 表里自己有封面」
（刮削写进来的）那条为了「换图立刻可见」直接返回 `Cache-Control: private, no-store`，而且全套
接口都没实现 ETag —— 浏览器连存都不许，于是一屏几十张、每张 200 KB+ 的 JPEG 每次刷新全重下。
刮削过的歌越多，看起来就越像「所有封面都在重载」。

**改动**（`src/server/routes/cover.rs`，`tags.rs` 只跟一个签名）：

- 三条来源统一带 **ETag**（`"长度-内容哈希"`），实现弱比较的 `If-None-Match` → **304 + 空 body**；
- 可变的那条从 `no-store` 改成 `private, max-age=0, must-revalidate`（允许存、每次回源校验，
  换图依然立刻可见）；
- 标签编辑页专用的 `/tags/cover` 保持 `no-store`（它就是要一次看新图）。

**验证**

| 检查 | 命令 | 结果 |
|---|---|---|
| 单测（封面路由） | `cargo test --lib routes::cover` | ✅ 9 passed（新增 3 条：ETag 稳定 / 304 无 body / 换图后旧 ETag 失效） |
| 全量 lib 单测 | `cargo test --quiet --lib` | ✅ 594 passed / 1 ignored |
| 基线 | `./harness/init.sh --quick` | ✅ 编译 + tsc 通过 |
| 实测（缓存文件路径） | `curl` 取 `/api/songs/73/cover` | ✅ 200 + `etag: "3bc90-…"` + `max-age=86400`；带 `If-None-Match` → **304，0 字节** |
| 实测（库里封面） | 往 `song_covers` 插一行再取 | ✅ `cache-control: private, max-age=0, must-revalidate`；条件请求 → **304，0 字节** |
| 实测（换图） | 改库里封面后带旧 ETag | ✅ 200 + 新图（254 字节）+ 新 ETag |

**没做**：没在 NAS 的浏览器上实测（上面是 curl + 临时实例）；如果升级后仍看到整张重下，
先看 DevTools 里该响应的 `cache-control` 与状态码，再排反代 / 「Disable cache」。


## 2026-12-10 · 收藏 / 歌单的空态指错路（worktree `fix-web-bug`）

**现象**：收藏页空着时提示「曲库为空。先去设置里加一个曲库根，然后扫描一次」，但曲库里明明有歌。

**根因**：`SongTable` 把「曲库为空」写死在组件里。音乐库 / 收藏 / 歌单 / 歌手详情共用这一个表，
于是**每个集合的空态都在喊曲库为空**。

**改动**：

- `song-table.tsx` 增加可选 `empty`（title / hint / action），不传才用曲库那套默认文案；
- `favorites.tsx`：「还没有收藏的歌」+「点歌曲行尾的心形就收藏了」+「去音乐库」；
- `playlist.tsx`：「这个歌单还是空的」+「⋯ 菜单里的『添加到歌单』」+「去音乐库」；
- `e2e/flow-05-playlists.spec.ts` 的断言跟着改（原断言 `这里还没有歌` 会失效）。

**验证**：`pnpm -C apps/web typecheck` 通过；`./harness/init.sh --quick` 通过；
从 vite dev server 拉 `favorites.tsx` / `playlist.tsx` 的转换产物，能匹配到新文案（说明模块在 dev 下正常编译）。
**未做**：e2e 未跑（阶段策略）、UI 未手动点（本机没有可登录账号）。


## 2026-12-11 · 窄屏实测反馈 5 项（feat-025，worktree `fix-web-mobile-polish`）

用户在手机上用了两天，提了 5 条，全在 web 端：

| # | 现象 | 根因 | 改法 |
|---|---|---|---|
| ① | 首页 → 播放页 → 返回，封面「刷一下」 | 路由切走时页面卸载，回来 data 回到 null → 先渲染一屏骨架 → 封面全部重新挂载 | useAsync 加可选 cacheKey（跨挂载复用结果），首页三处取数带上键 |
| ② | 播放页那对「封面 / 歌词」tab 多余 | — | 删掉，改点封面看歌词、点歌词回封面（桌面无效） |
| ③ | 窄屏歌词太靠下、上下渐隐不对称 | 歌词栏没有高度约束、靠外层滚动；渐隐 2%→26%→74%→98%，上下留白 8%/46% 都不对称 | 窄屏独占 100dvh-56px、外层不滚；渐隐与留白都改成对称；切页时 rAF 后重新居中 |
| ④ | 窄屏抽屉字号太小 | 导航 14px（桌面尺寸） | 抽屉内 16px + 图标 5 + 行高 3；歌单区与刮削指示器同步 |
| ⑤ | 窄屏 toast 在底部，被播放条压 | Viewport 固定在 bottom | 窄屏改 top-3，单条改顶部锚定、--peek 取负让多条向下堆 |

**证据**（临时 Playwright 脚本，390×844 / 1440×900，跑完已删除）：

- 把 /api/library、/api/history 人为延迟 1.5s，切回首页 120ms 时 main img = 1、.animate-pulse = 0（改之前是一屏骨架）
- 抽屉导航 getComputedStyle().fontSize = 16px
- 歌词当前行 y = 385（视口 844，居中）
- toast box y = 12（顶部），宽 358
- 桌面 button[aria-label=显示歌词] 计数 = 0（没有被移动端逻辑污染）

./harness/init.sh --quick 通过；正式 e2e 未跑（阶段策略）。


## 2026-12-11 · 首页问候语（feat-027）

用户反馈「一直是晚上好」。确实写死了（`home.tsx` 里直接 `，晚上好`）。
改成按本地时间分档：0–5 夜深了 / 5–9 早上好 / 9–11 上午好 / 11–13 中午好 /
13–18 下午好 / 18–23 晚上好 / 23–24 夜深了。

证据：Playwright `page.clock.install` 固定系统时间到 7 个点逐个断言标题文案，全通过。


## 2026-12-13 · 歌词时间轴口径对齐（feat-028）

用户截图：歌词显示成 `[0:00:41]你曾记得`，方括号裸露、高亮是猜的。

**链路**：后端 `is_timestamp_tag` 认 `[mm:ss]` 和 `[h:mm:ss]`（QQ QRC 转出来的），
刮削时会把带时间轴的歌词拆进 `timed_lyrics`；但**扫描入库不拆**（USLT 原样进 `lyrics`），
而前端 `parseLrc` 只认两段式 → 三段式整首退化「纯文本」。

**改法**：抽出 `apps/web/src/lib/lyrics.ts`，两段/三段、多时间戳、CRLF、元数据标签一起管；
`now.tsx` 与 `player-bar.tsx` 共用（以前各写一份）。

**证据**：浏览器内直接 import 模块做断言（41000 / 12340 / 多戳展开 / [ar:] 丢弃）；
Playwright 走真流程把歌词 PATCH 成三段式后，播放页歌词区 4 行干净文本、不含 `[0:0`。

**还没做的**：扫描入库时没有把「USLT 里的 LRC」拆进 `timed_lyrics` —— 现在靠前端兜住，
但其它客户端（移动端）如果只读 `timed_lyrics` 就会拿不到时间轴。要修的话是 Rust 侧一行判断 + 一次重扫。


## 2026-12-13 · 接受入库后请求还挂在待处理（feat-030）

现象：用户点了「接受并入库」，曲库里确实有这首歌，但请求仍是「待确认」、候选卡还在，
试听还是 0:00 / 0:00。

**根因（顺序问题）**：`approve` 先把文件 rename 进曲库，**之后**才去抢扫描锁。
曲库正在扫描时（2500+ 首的库很常见）这里返回 409「稍等几秒再点」，但文件已经搬走了：
staging 空 → 候选试听 404 → 候选仍 Review、请求仍 pending；下一次自动扫描把歌收进库，
于是「明明入库了，请求还在这儿」；再点一次报「候选文件已经不在了」——点不动也删不掉。

**改法**：
1. `claim_scan` 提到 rename 之前 —— 409 时什么都没发生，用户重试即可；
2. 自愈：候选文件不在、但目标位置已有这首（含 `-2`/`-3` 撞名后缀）时，
   按那份文件把账结掉（approved + 关联歌曲 + done），不再报死错。

**证据**：`cargo test --lib server::routes::fetch` 3 passed（新增 finds_plain_then_suffixed_dest）；
`cargo build` 通过；`./harness/init.sh --quick` 通过。并发 409 那条没有端到端复现，靠代码顺序保证。

**用户侧清理**：升级后再点一次「接受并入库」会自愈；或者点「拒绝」清掉候选，再用「关联已有」挂上那首歌。


# progress.md —— 进度与交接

> 一个文件管两件事：**这一轮到哪了**（当面看）和**下个会话怎么接**（隔天看）。
> 不再单独维护交接单——两份必然漂移。

## 当前状态

- **最后更新**：2026-12-10 09:20
- **当前 feature**：feat-020 移动端 v1 —— 已 done：11 屏接真 API，iPhone 16 Pro 模拟器
  构建 / 启动 / 首页 / 播放页通过；锁屏与后台播放仍未手动验
- **上一项**：feat-015 本地打包 + 入口 + Logo —— 已完成并提交（2026-12-09）
- **分支**：main，本地领先 origin/main（尚未推送）；fpk 与移动端这一轮都未提交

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

### 9. 移动端页面设计（feat-020，2026-12-09）

- 结论：手机是**消费端**，4 Tab（首页 / 曲库 / 搜索 / 我的）+ 全屏播放页 + 队列 Sheet；
  管理 / 扫描 / 刮削 / 标签编辑留在 PC；点歌 v1 不做
- 交付：`docs/mobile-design.md`（11 屏规格、令牌、组件、Expo 路由映射）+
  `docs/mobile-prototype/`（零依赖可交互原型：index.html + app.css + app.js）
- 视觉沿用 Web 暗色令牌（oklch 同值）、Geist + PingFang、lucide 图标；触控 ≥44、安全区 47/34
- 截图：`render-shots.mjs` 用本机 Chrome DevTools Protocol 固定 390×844 @2x，
  出 19 张 + 1 张总览（`shots/00-overview.png`）；没装 Playwright / 浏览器内核
- 交互自测：无头 Chrome 点 14 条链路（首页→播放→返回→切 Tab→歌手→专辑→歌单→队列→搜索→歌词展开/收起）全过
- 歌词交互（2026-12-09 追加）：点封面 / 右下角「歌词」/ 底部「词」→ 歌词在 320×320 舞台内展开并
  盖住封面（180ms 淡入 + 8px 上移），标题与控制区不动
- 歌词视觉（2026-12-09 二次调整，用户说「不该有个框」）：去掉卡片底色/圆角/边框，直接铺在页面底上；
  上下用 mask 渐隐，当前行白 + 650 字重，其余 57% 灰；收起改成右上角箭头（底部「词」仍可切换）
- 原缺口已处理：token 24h 无 refresh → 本轮补了 `POST /api/auth/refresh` + 移动端 401 重试；
  原型只表达版式/状态，真机字体与安全区仍需实现时校对

### 10. 移动端 Expo 实现（feat-020，2026-12-09 继续）

- 设计已批准；按计划建 `apps/mobile`（Expo SDK 58 / RN 0.88 / Expo Router / StyleSheet，不用 NativeWind）
- 11 条路由全部落地：连接、首页、曲库（歌曲/专辑/歌手）、专辑、歌手、搜索、播放页、队列、歌单列表/详情、收藏历史、我的
- 后端补 `POST /api/auth/refresh`（有效令牌换新令牌）+ `auth::tests::refresh_issues_token_for_logged_in_user_only` 通过；core 加 `auth.refresh`
- 播放器：core QueueState 为真源，AudioPlaylist 负责出声；封面/流媒体带 Authorization；锁屏封面下载到 cache；
  队列快照持久化，冷启动恢复暂停态；历史 >1s 才记
- 歌词：LRC 解析 + 当前行高亮/居中；纯文本降级；无歌词不切舞台（toast「这首歌没有歌词」）
- 环境：`.env.local` 默认 `http://127.0.0.1:8080`，本地临时库 3 首（root/password123），NAS 只读验证另做
- 已验证：`pnpm -C apps/mobile typecheck`、`npx expo export --platform ios/web`、Playwright 登录→首页→曲库→专辑→播放页→
  搜索→我的；无嵌套 button 警告，无 JS 运行时错误；封面 404 是因为 fixtures 本身没有内嵌封面
- 首页对齐原型（2026-12-10）：问候去掉用户名、统计恢复“共 N 首歌曲 · 听过 M 次”；
  「最近播放」常驻（空态给去曲库入口）、「我的歌单」改回 104 横滑卡；Tab 聚焦时重拉历史 / 歌单。
- 已完成：iOS 原生构建 `Build Succeeded`，iPhone 16 Pro 模拟器实际启动；登录页、首页真实封面、
  播放页截图在 `apps/mobile/screenshots/ios/`；播放中实际看到 0:08/3:36 与暂停键。
  为锁屏的 Mac 临时加过 `__DEV__` 自动登录 / 自动播放钩子，截图后已删除。
- 全 App 页面标准调研（2026-12-12）：新增 docs/music-app-standards/（5 个 App 官方截图 +
  全局壳 + 9 页标准 + 系统规则 + 差距清单）。先定页面骨架，不先改样式。
- 播放页布局调研（2026-12-11）：新增 docs/player-layout-research/（App Store 参考截图 +
  A Gallery / B Vinyl / C Immersive 三个方向 + 对比总览图）；等用户选方向后再改布局，先不动细节。
- 播放页二次排版（2026-12-10）：去掉歌词右上角箭头，点击歌词任意空白/文字处切换；
  拖动滚动不会误触（touch 位移 >12px 或 onScrollBeginDrag 即忽略）。歌曲信息压成两行：
  标题 + 收藏心 + 格式胶囊 / 歌手 · 专辑；删掉最下面单独的心/更多行，控件贴底。
- 播放页重做（2026-12-10）：全屏 card（不再 iOS sheet）；封面高度模糊作整页背景；
  去掉封面「歌词」pill 和底部歌词按钮，点封面进歌词、右上角箭头退出；底部用
  space-between 排满；歌词移除圆角框 / 渐隐遮罩，直接铺在模糊背景上。
  歌词解析补 `timed_lyrics` 为空时回退解析 `lyrics` 里的 LRC，过滤作词/作曲等制作名单，
  当前行高亮 + 自动滚动；现在不再把 `[00:14.71]` 原样显示。
- 播放全部双声修复（2026-12-10）：用户点专辑「播放全部」出现两首同时播。根因是
  expo-audio 的 `AudioPlaylist.destroy()` 只从原生 registry 移除，**不会 pause AVPlayer**；
  重建队列时旧 playlist 还在出声。现在 `buildPlaylist` / 清空 / 卸载前统一
  `pause() → destroy()`，并给 status / trackChanged 监听加「只认当前 playlist」的 guard，
  旧 playlist 的迟到事件不会回写 UI / 历史。
- 下一首不同步修复（2026-12-10）：用户反馈点下一首 UI 已切但旧曲还在放。原生
  `AudioPlaylist.skipTo(index)` 会重建 items，但在播放中偶发旧 item 继续出声；改为
  `pause() → 原生 next() → play()`，并用 `playlist.playing`（原生状态）决定是否恢复播放，
  不再用 React 的 `playing` 闭包判断。上一首 / 点队列仍用 skipTo，但同样先 pause 再 play。
- 「最近播放」为空修复（2026-12-10）：历史只在切歌 / 卸载时 flush；用户一首首点歌、
  或点专辑「播放全部」时直接替换队列，没有 flush 上一首，所以后端 history 恒 0。
  现在 `playList`（所有点歌 / 播放全部入口）在替换队列前先 flush；实测 NAS 上
  `/api/history` 出现 `给你们 / 4000ms`，首页显示「听过 1 次」和最近播放卡。
- 模拟器“连不上服务器”排查（2026-12-10）：不是页面缺失，是测试会话仍指向
  `http://127.0.0.1:8080`（验证用临时库，已停）；NAS `192.168.6.194:8080` healthz 正常。
  已清掉模拟器测试会话并把连接页默认地址改回 NAS；另加“我的 → 服务器 → 切换”，
  不用先退出登录才能换地址。
- 未完成：锁屏控制、后台播放、真实键盘输入登录未手动验；Android 未构建；e2e 未跑（阶段策略）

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
| 移动端原型截图（2026-12-09） | `node docs/mobile-prototype/render-shots.mjs` | ✅ 19 张 780×1688 + 总览；无头 Chrome CDP |
| 移动端点击链路（2026-12-09） | 无头 Chrome 点 14 条路径并断言 hash/内容 | ✅ 14/14 通过（含歌词展开/收起）；未在真机 / Expo 验证 |
| 移动端类型检查（2026-12-09） | `pnpm -C apps/mobile typecheck` | ✅ 通过（typedRoutes 动态路径已收口） |
| 移动端 JS bundle（2026-12-09） | `npx expo export --platform ios` / `web` | ✅ iOS 5.5MB hbc；web 1.1MB entry |
| 移动端 Web 点测（2026-12-09） | Playwright 390×844 登录→首页→曲库→专辑→播放页→队列→搜索→我的 | ✅ 数据与布局正常；无 JS 运行时错误；截图在 `apps/mobile/screenshots/web/` |
| 后端 refresh（2026-12-09） | `cargo test refresh_issues_token` | ✅ 1 passed；本地 serve 实测 200、旧 token 仍可用、匿名 401 |
| iOS 原生构建（2026-12-10） | `npx expo run:ios --device 'iPhone 16 Pro'` | ✅ **Build Succeeded**；iPhone 16 Pro (iOS 18.3) 启动，登录页 / 首页真实封面 / 播放页截图在 `apps/mobile/screenshots/ios/`；播放中观察到 0:08/3:36 与暂停键 |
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
4. **feat-020 剩余验证**：锁屏控制 / 后台播放 / 真实键盘输入登录 / Android 构建；
   iOS 已构建通过。若 `ios/` 被清过，先 `npx expo prebuild --platform ios`（**会清空 ios/**）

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

---

## 2026-12-10 · 插件运行时依赖（worktree `fix-web-bug`）

**起因**：NAS 上点「搜索下载」报 `yt-dlp: 借 worker 失败（启动插件进程失败：No such file or directory (os error 2)）`。
根因不是 yt-dlp，是插件清单从 `.js` 推出的 `["node", …]` 里 **node 不在服务进程的 PATH 上**：
飞牛把运行时只装在 `/var/apps/nodejs_v24/target/bin`，全家都不进系统 PATH。

**做法**（对齐同作者 media-robot 的 fpk）：

1. `deploy/fpk/manifest` 加 `install_dep_apps = nodejs_v24` —— 安装时由飞牛自动拉 Node 24 运行时；
   `desc` 同步改成「内置插件需要 Node.js 运行时，安装时自动拉取」（原来写的是「不依赖 Node」）。
2. `deploy/fpk/cmd/main` 的 `start_app()` 里用 `/var/apps/nodejs_v*/target/bin` **glob** 兜底注入 PATH
   （不写死 v24，飞牛换版本不用改）；没有 node 时 PATH 原样不动。
3. 插件入口**只收 `.js`**：`registry` 扫描 / `find_entry` / 上传白名单 / 前端上传框都收口，
   非 `.js` 进 `skipped` 并写清原因；`plugins/examples/example.{py,sh}` 删除，e2e 只留 node 那条。

**验证（实际跑过的命令）**

| 检查 | 命令 | 结果 |
|---|---|---|
| 基线 | `./harness/init.sh --quick` | ✅ 编译 4.51s + `tsc --noEmit` 通过（改动后又跑了一遍） |
| 测试编译 | `cargo test --no-run --quiet` | ✅ 通过 |
| 插件单测 | `cargo test --quiet --lib plugin::` | ✅ 141 passed / 1 ignored |
| 插件 e2e | `cargo test --quiet --test plugin_e2e` | ✅ 2 passed（node 端到端 + musicbrainz 离线自检） |
| 启动脚本语法 | `bash -n deploy/fpk/cmd/main` | ✅ 通过 |
| PATH 注入逻辑 | 用 `/tmp/fake_nodejs` 模拟 `/var/apps` glob | ✅ 有 node → 前置到 PATH 首位；无 node → PATH 不变 |
| 服务冒烟 | 重启 `scripts/dev.sh` 后 `GET /healthz` | ✅ 200，6 个插件全加载、`skipped_count` 0 |

**没做 / 下一棒**

- **没打 fpk**（要走 zigbuild 交叉编译整条链），也**没在真 NAS 上装过**；`install_dep_apps` 字段的正确性依据是
  media-robot 的同名 manifest（同 fnOS、同 fnpack）。下次出包要实测一次「安装即带 Node 24」。
- 全量 `cargo test` 未跑（阶段策略）；e2e（Playwright）未跑。
- 分支 `fix-web-bug` 未合并：合并时 `harness/feature_list.json` / 本文件会和主工作区的移动端改动冲突，手写一次即可。


## 2026-12-10 · 封面每次刷新都重新加载（worktree `fix-web-bug`）

**现象**：NAS 上每次刷新，所有封面都重新加载。

**根因**：`GET /api/songs/{id}/cover` 有四条来源，其中「这首歌在 `song_covers` 表里自己有封面」
（刮削写进来的）那条为了「换图立刻可见」直接返回 `Cache-Control: private, no-store`，而且全套
接口都没实现 ETag —— 浏览器连存都不许，于是一屏几十张、每张 200 KB+ 的 JPEG 每次刷新全重下。
刮削过的歌越多，看起来就越像「所有封面都在重载」。

**改动**（`src/server/routes/cover.rs`，`tags.rs` 只跟一个签名）：

- 三条来源统一带 **ETag**（`"长度-内容哈希"`），实现弱比较的 `If-None-Match` → **304 + 空 body**；
- 可变的那条从 `no-store` 改成 `private, max-age=0, must-revalidate`（允许存、每次回源校验，
  换图依然立刻可见）；
- 标签编辑页专用的 `/tags/cover` 保持 `no-store`（它就是要一次看新图）。

**验证**

| 检查 | 命令 | 结果 |
|---|---|---|
| 单测（封面路由） | `cargo test --lib routes::cover` | ✅ 9 passed（新增 3 条：ETag 稳定 / 304 无 body / 换图后旧 ETag 失效） |
| 全量 lib 单测 | `cargo test --quiet --lib` | ✅ 594 passed / 1 ignored |
| 基线 | `./harness/init.sh --quick` | ✅ 编译 + tsc 通过 |
| 实测（缓存文件路径） | `curl` 取 `/api/songs/73/cover` | ✅ 200 + `etag: "3bc90-…"` + `max-age=86400`；带 `If-None-Match` → **304，0 字节** |
| 实测（库里封面） | 往 `song_covers` 插一行再取 | ✅ `cache-control: private, max-age=0, must-revalidate`；条件请求 → **304，0 字节** |
| 实测（换图） | 改库里封面后带旧 ETag | ✅ 200 + 新图（254 字节）+ 新 ETag |

**没做**：没在 NAS 的浏览器上实测（上面是 curl + 临时实例）；如果升级后仍看到整张重下，
先看 DevTools 里该响应的 `cache-control` 与状态码，再排反代 / 「Disable cache」。


## 2026-12-10 · 收藏 / 歌单的空态指错路（worktree `fix-web-bug`）

**现象**：收藏页空着时提示「曲库为空。先去设置里加一个曲库根，然后扫描一次」，但曲库里明明有歌。

**根因**：`SongTable` 把「曲库为空」写死在组件里。音乐库 / 收藏 / 歌单 / 歌手详情共用这一个表，
于是**每个集合的空态都在喊曲库为空**。

**改动**：

- `song-table.tsx` 增加可选 `empty`（title / hint / action），不传才用曲库那套默认文案；
- `favorites.tsx`：「还没有收藏的歌」+「点歌曲行尾的心形就收藏了」+「去音乐库」；
- `playlist.tsx`：「这个歌单还是空的」+「⋯ 菜单里的『添加到歌单』」+「去音乐库」；
- `e2e/flow-05-playlists.spec.ts` 的断言跟着改（原断言 `这里还没有歌` 会失效）。

**验证**：`pnpm -C apps/web typecheck` 通过；`./harness/init.sh --quick` 通过；
从 vite dev server 拉 `favorites.tsx` / `playlist.tsx` 的转换产物，能匹配到新文案（说明模块在 dev 下正常编译）。
**未做**：e2e 未跑（阶段策略）、UI 未手动点（本机没有可登录账号）。


## 2026-12-11 · 窄屏实测反馈 5 项（feat-025，worktree `fix-web-mobile-polish`）

用户在手机上用了两天，提了 5 条，全在 web 端：

| # | 现象 | 根因 | 改法 |
|---|---|---|---|
| ① | 首页 → 播放页 → 返回，封面「刷一下」 | 路由切走时页面卸载，回来 data 回到 null → 先渲染一屏骨架 → 封面全部重新挂载 | useAsync 加可选 cacheKey（跨挂载复用结果），首页三处取数带上键 |
| ② | 播放页那对「封面 / 歌词」tab 多余 | — | 删掉，改点封面看歌词、点歌词回封面（桌面无效） |
| ③ | 窄屏歌词太靠下、上下渐隐不对称 | 歌词栏没有高度约束、靠外层滚动；渐隐 2%→26%→74%→98%，上下留白 8%/46% 都不对称 | 窄屏独占 100dvh-56px、外层不滚；渐隐与留白都改成对称；切页时 rAF 后重新居中 |
| ④ | 窄屏抽屉字号太小 | 导航 14px（桌面尺寸） | 抽屉内 16px + 图标 5 + 行高 3；歌单区与刮削指示器同步 |
| ⑤ | 窄屏 toast 在底部，被播放条压 | Viewport 固定在 bottom | 窄屏改 top-3，单条改顶部锚定、--peek 取负让多条向下堆 |

**证据**（临时 Playwright 脚本，390×844 / 1440×900，跑完已删除）：

- 把 /api/library、/api/history 人为延迟 1.5s，切回首页 120ms 时 main img = 1、.animate-pulse = 0（改之前是一屏骨架）
- 抽屉导航 getComputedStyle().fontSize = 16px
- 歌词当前行 y = 385（视口 844，居中）
- toast box y = 12（顶部），宽 358
- 桌面 button[aria-label=显示歌词] 计数 = 0（没有被移动端逻辑污染）

./harness/init.sh --quick 通过；正式 e2e 未跑（阶段策略）。


## 2026-12-11 · 首页问候语（feat-027）

用户反馈「一直是晚上好」。确实写死了（`home.tsx` 里直接 `，晚上好`）。
改成按本地时间分档：0–5 夜深了 / 5–9 早上好 / 9–11 上午好 / 11–13 中午好 /
13–18 下午好 / 18–23 晚上好 / 23–24 夜深了。

证据：Playwright `page.clock.install` 固定系统时间到 7 个点逐个断言标题文案，全通过。


## 2026-12-13 · 歌词时间轴口径对齐（feat-028）

用户截图：歌词显示成 `[0:00:41]你曾记得`，方括号裸露、高亮是猜的。

**链路**：后端 `is_timestamp_tag` 认 `[mm:ss]` 和 `[h:mm:ss]`（QQ QRC 转出来的），
刮削时会把带时间轴的歌词拆进 `timed_lyrics`；但**扫描入库不拆**（USLT 原样进 `lyrics`），
而前端 `parseLrc` 只认两段式 → 三段式整首退化「纯文本」。

**改法**：抽出 `apps/web/src/lib/lyrics.ts`，两段/三段、多时间戳、CRLF、元数据标签一起管；
`now.tsx` 与 `player-bar.tsx` 共用（以前各写一份）。

**证据**：浏览器内直接 import 模块做断言（41000 / 12340 / 多戳展开 / [ar:] 丢弃）；
Playwright 走真流程把歌词 PATCH 成三段式后，播放页歌词区 4 行干净文本、不含 `[0:0`。

**还没做的**：扫描入库时没有把「USLT 里的 LRC」拆进 `timed_lyrics` —— 现在靠前端兜住，
但其它客户端（移动端）如果只读 `timed_lyrics` 就会拿不到时间轴。要修的话是 Rust 侧一行判断 + 一次重扫。


# progress.md —— 进度与交接

> 一个文件管两件事：**这一轮到哪了**（当面看）和**下个会话怎么接**（隔天看）。
> 不再单独维护交接单——两份必然漂移。

## 当前状态

- **最后更新**：2026-12-10 09:20
- **当前 feature**：feat-020 移动端 v1 —— 已 done：11 屏接真 API，iPhone 16 Pro 模拟器
  构建 / 启动 / 首页 / 播放页通过；锁屏与后台播放仍未手动验
- **上一项**：feat-015 本地打包 + 入口 + Logo —— 已完成并提交（2026-12-09）
- **分支**：main，本地领先 origin/main（尚未推送）；fpk 与移动端这一轮都未提交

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

### 9. 移动端页面设计（feat-020，2026-12-09）

- 结论：手机是**消费端**，4 Tab（首页 / 曲库 / 搜索 / 我的）+ 全屏播放页 + 队列 Sheet；
  管理 / 扫描 / 刮削 / 标签编辑留在 PC；点歌 v1 不做
- 交付：`docs/mobile-design.md`（11 屏规格、令牌、组件、Expo 路由映射）+
  `docs/mobile-prototype/`（零依赖可交互原型：index.html + app.css + app.js）
- 视觉沿用 Web 暗色令牌（oklch 同值）、Geist + PingFang、lucide 图标；触控 ≥44、安全区 47/34
- 截图：`render-shots.mjs` 用本机 Chrome DevTools Protocol 固定 390×844 @2x，
  出 19 张 + 1 张总览（`shots/00-overview.png`）；没装 Playwright / 浏览器内核
- 交互自测：无头 Chrome 点 14 条链路（首页→播放→返回→切 Tab→歌手→专辑→歌单→队列→搜索→歌词展开/收起）全过
- 歌词交互（2026-12-09 追加）：点封面 / 右下角「歌词」/ 底部「词」→ 歌词在 320×320 舞台内展开并
  盖住封面（180ms 淡入 + 8px 上移），标题与控制区不动
- 歌词视觉（2026-12-09 二次调整，用户说「不该有个框」）：去掉卡片底色/圆角/边框，直接铺在页面底上；
  上下用 mask 渐隐，当前行白 + 650 字重，其余 57% 灰；收起改成右上角箭头（底部「词」仍可切换）
- 原缺口已处理：token 24h 无 refresh → 本轮补了 `POST /api/auth/refresh` + 移动端 401 重试；
  原型只表达版式/状态，真机字体与安全区仍需实现时校对

### 10. 移动端 Expo 实现（feat-020，2026-12-09 继续）

- 设计已批准；按计划建 `apps/mobile`（Expo SDK 58 / RN 0.88 / Expo Router / StyleSheet，不用 NativeWind）
- 11 条路由全部落地：连接、首页、曲库（歌曲/专辑/歌手）、专辑、歌手、搜索、播放页、队列、歌单列表/详情、收藏历史、我的
- 后端补 `POST /api/auth/refresh`（有效令牌换新令牌）+ `auth::tests::refresh_issues_token_for_logged_in_user_only` 通过；core 加 `auth.refresh`
- 播放器：core QueueState 为真源，AudioPlaylist 负责出声；封面/流媒体带 Authorization；锁屏封面下载到 cache；
  队列快照持久化，冷启动恢复暂停态；历史 >1s 才记
- 歌词：LRC 解析 + 当前行高亮/居中；纯文本降级；无歌词不切舞台（toast「这首歌没有歌词」）
- 环境：`.env.local` 默认 `http://127.0.0.1:8080`，本地临时库 3 首（root/password123），NAS 只读验证另做
- 已验证：`pnpm -C apps/mobile typecheck`、`npx expo export --platform ios/web`、Playwright 登录→首页→曲库→专辑→播放页→
  搜索→我的；无嵌套 button 警告，无 JS 运行时错误；封面 404 是因为 fixtures 本身没有内嵌封面
- 首页对齐原型（2026-12-10）：问候去掉用户名、统计恢复“共 N 首歌曲 · 听过 M 次”；
  「最近播放」常驻（空态给去曲库入口）、「我的歌单」改回 104 横滑卡；Tab 聚焦时重拉历史 / 歌单。
- 已完成：iOS 原生构建 `Build Succeeded`，iPhone 16 Pro 模拟器实际启动；登录页、首页真实封面、
  播放页截图在 `apps/mobile/screenshots/ios/`；播放中实际看到 0:08/3:36 与暂停键。
  为锁屏的 Mac 临时加过 `__DEV__` 自动登录 / 自动播放钩子，截图后已删除。
- 全 App 页面标准调研（2026-12-12）：新增 docs/music-app-standards/（5 个 App 官方截图 +
  全局壳 + 9 页标准 + 系统规则 + 差距清单）。先定页面骨架，不先改样式。
- 播放页布局调研（2026-12-11）：新增 docs/player-layout-research/（App Store 参考截图 +
  A Gallery / B Vinyl / C Immersive 三个方向 + 对比总览图）；等用户选方向后再改布局，先不动细节。
- 播放页二次排版（2026-12-10）：去掉歌词右上角箭头，点击歌词任意空白/文字处切换；
  拖动滚动不会误触（touch 位移 >12px 或 onScrollBeginDrag 即忽略）。歌曲信息压成两行：
  标题 + 收藏心 + 格式胶囊 / 歌手 · 专辑；删掉最下面单独的心/更多行，控件贴底。
- 播放页重做（2026-12-10）：全屏 card（不再 iOS sheet）；封面高度模糊作整页背景；
  去掉封面「歌词」pill 和底部歌词按钮，点封面进歌词、右上角箭头退出；底部用
  space-between 排满；歌词移除圆角框 / 渐隐遮罩，直接铺在模糊背景上。
  歌词解析补 `timed_lyrics` 为空时回退解析 `lyrics` 里的 LRC，过滤作词/作曲等制作名单，
  当前行高亮 + 自动滚动；现在不再把 `[00:14.71]` 原样显示。
- 播放全部双声修复（2026-12-10）：用户点专辑「播放全部」出现两首同时播。根因是
  expo-audio 的 `AudioPlaylist.destroy()` 只从原生 registry 移除，**不会 pause AVPlayer**；
  重建队列时旧 playlist 还在出声。现在 `buildPlaylist` / 清空 / 卸载前统一
  `pause() → destroy()`，并给 status / trackChanged 监听加「只认当前 playlist」的 guard，
  旧 playlist 的迟到事件不会回写 UI / 历史。
- 下一首不同步修复（2026-12-10）：用户反馈点下一首 UI 已切但旧曲还在放。原生
  `AudioPlaylist.skipTo(index)` 会重建 items，但在播放中偶发旧 item 继续出声；改为
  `pause() → 原生 next() → play()`，并用 `playlist.playing`（原生状态）决定是否恢复播放，
  不再用 React 的 `playing` 闭包判断。上一首 / 点队列仍用 skipTo，但同样先 pause 再 play。
- 「最近播放」为空修复（2026-12-10）：历史只在切歌 / 卸载时 flush；用户一首首点歌、
  或点专辑「播放全部」时直接替换队列，没有 flush 上一首，所以后端 history 恒 0。
  现在 `playList`（所有点歌 / 播放全部入口）在替换队列前先 flush；实测 NAS 上
  `/api/history` 出现 `给你们 / 4000ms`，首页显示「听过 1 次」和最近播放卡。
- 模拟器“连不上服务器”排查（2026-12-10）：不是页面缺失，是测试会话仍指向
  `http://127.0.0.1:8080`（验证用临时库，已停）；NAS `192.168.6.194:8080` healthz 正常。
  已清掉模拟器测试会话并把连接页默认地址改回 NAS；另加“我的 → 服务器 → 切换”，
  不用先退出登录才能换地址。
- 未完成：锁屏控制、后台播放、真实键盘输入登录未手动验；Android 未构建；e2e 未跑（阶段策略）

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
| 移动端原型截图（2026-12-09） | `node docs/mobile-prototype/render-shots.mjs` | ✅ 19 张 780×1688 + 总览；无头 Chrome CDP |
| 移动端点击链路（2026-12-09） | 无头 Chrome 点 14 条路径并断言 hash/内容 | ✅ 14/14 通过（含歌词展开/收起）；未在真机 / Expo 验证 |
| 移动端类型检查（2026-12-09） | `pnpm -C apps/mobile typecheck` | ✅ 通过（typedRoutes 动态路径已收口） |
| 移动端 JS bundle（2026-12-09） | `npx expo export --platform ios` / `web` | ✅ iOS 5.5MB hbc；web 1.1MB entry |
| 移动端 Web 点测（2026-12-09） | Playwright 390×844 登录→首页→曲库→专辑→播放页→队列→搜索→我的 | ✅ 数据与布局正常；无 JS 运行时错误；截图在 `apps/mobile/screenshots/web/` |
| 后端 refresh（2026-12-09） | `cargo test refresh_issues_token` | ✅ 1 passed；本地 serve 实测 200、旧 token 仍可用、匿名 401 |
| iOS 原生构建（2026-12-10） | `npx expo run:ios --device 'iPhone 16 Pro'` | ✅ **Build Succeeded**；iPhone 16 Pro (iOS 18.3) 启动，登录页 / 首页真实封面 / 播放页截图在 `apps/mobile/screenshots/ios/`；播放中观察到 0:08/3:36 与暂停键 |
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
4. **feat-020 剩余验证**：锁屏控制 / 后台播放 / 真实键盘输入登录 / Android 构建；
   iOS 已构建通过。若 `ios/` 被清过，先 `npx expo prebuild --platform ios`（**会清空 ios/**）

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

---

## 2026-12-10 · 插件运行时依赖（worktree `fix-web-bug`）

**起因**：NAS 上点「搜索下载」报 `yt-dlp: 借 worker 失败（启动插件进程失败：No such file or directory (os error 2)）`。
根因不是 yt-dlp，是插件清单从 `.js` 推出的 `["node", …]` 里 **node 不在服务进程的 PATH 上**：
飞牛把运行时只装在 `/var/apps/nodejs_v24/target/bin`，全家都不进系统 PATH。

**做法**（对齐同作者 media-robot 的 fpk）：

1. `deploy/fpk/manifest` 加 `install_dep_apps = nodejs_v24` —— 安装时由飞牛自动拉 Node 24 运行时；
   `desc` 同步改成「内置插件需要 Node.js 运行时，安装时自动拉取」（原来写的是「不依赖 Node」）。
2. `deploy/fpk/cmd/main` 的 `start_app()` 里用 `/var/apps/nodejs_v*/target/bin` **glob** 兜底注入 PATH
   （不写死 v24，飞牛换版本不用改）；没有 node 时 PATH 原样不动。

### 2026-12-13 · JS ThemeProvider + Android 播放

- 移动端主题改为纯 JS ThemeProvider：light / dark / system，iOS/Android 共用同一套 palette 和 useTheme / useThemedStyles。
- 37 个页面/组件从静态 colors + StyleSheet.create 迁到 createStyles(colors)；播放器/封面/渐变/唱臂按 scheme 分支。
- 删除 iOS DynamicColorIOS / Android PlatformColor 主题路径；Android 不再隐藏手动三档。
- expo-audio 升级到 59.0.0（官方 PR #51745 修复 Android AudioPlaylist headers）；新增 postinstall 只调整 AAR metadata minCompileMinorSdk 1 -> 0，兼容当前 android-37.0。
- 删除 expo-audio 源码 patch、buildFromSource、/api/stream?token= workaround。
- 验证：Android 实机 media_session state=PLAYING / error=null；Android/iOS 首页、Me、播放器浅/深色截图；系统模式随系统切换。
- pnpm -C apps/mobile typecheck、cargo check、./harness/init.sh --quick、npx expo export --platform ios --platform android 通过。

### 2026-12-13 · 播放器封面与黑胶边缘

- 播放器封面优先读 cacheCover 的本地文件（播放队列切换时已下载），未命中时不再盖一层不透明 pending，先显示渐变占位，图片到达后直接铺上。
- Android Image 关闭 fadeDuration，减少封面延迟感。
- 黑胶边缘闪烁：把 border / shadow / elevation 从旋转的 Animated.View 移到静态 halo；旋转层只保留背景，并开启 renderToHardwareTextureAndroid。
- 屏蔽 expo-audio 开发期 lock screen service not connected 的 LogBox 提示。
- 验证：Android 播放器封面立即显示；typecheck、cargo check、quick、expo export 通过。

### 2026-12-13 · Android 播放音量/破音排查

- 查 Android 系统 STREAM_MUSIC：初始 streamVolume=5/15，扬声器路由正常；这直接造成“声音小”。
- AudioTrack / MediaCodec 日志无 underrun，播放状态 PLAYING；破音更像模拟器/宿主音频输出或系统音效，不是应用层缓冲错误。
- 播放器显式设 speaker 路由，native playlist volume=1，避免被默认/陈旧音量衰减。
- 如真机仍异常，下一步对比同一文件本地播放、关闭蓝牙绝对音量/系统音效后再判断。
- typecheck、quick、expo export 通过。

### 2026-12-13 · Android 模拟器卡顿

- 原因：DEMO AVD 配置为 hw.cpu.ncore=1、hw.ramSize=2048，且启动命令强制 -gpu swiftshader_indirect（软件 GPU）。
- 处理：改为 hw.cpu.ncore=4、hw.ramSize=4096、hw.gpu.mode=host，启动用 -gpu host -cores 4 -memory 4096。
- 结果：4 vCPU、GPU missed frame count=0；106 帧中 7.55% janky / 50th 17ms，日常滚动可接受。
- 同一瓶颈也会放大音频爆音；媒体音量已从 5/15 提到 13/15。

### 2026-12-13 · 音频缓存 + 离线退出

- 新增 src/lib/audio-cache.ts：播放时后台下载当前/下两首到 cache/audio，队列构建优先用本地文件；1.5GB LRU，Me 显示封面+音频占用并可清理。
- 封面缓存清理：删除 covers 文件并 bump cover URL version，让 RN Image 重新拉取（没有引入 expo-image 原生依赖）。
- 离线退出/切换账号：logout 先本地清 token/会话，再 fire-and-forget 调服务端登出，弱网不会再卡在“没反应”。
- 实机/模拟器验证：iOS Me 显示 174MB，cache/audio 有 3 个 flac（169MB）；typecheck、quick、expo export 通过。
- 限制：当前正在播放的流不会中途切成本地文件；缓存从下次队列/重启生效。

---

## 2026-12-14 · harness 状态 skill 套件（.agents/skills）

- 新增 4 个项目级 skill：`feat-list`（看列表/详情/next）、`feat-add`（自动 id + 校验依赖）、`feat-edit`（status / evidence / active）、`progress`（当前状态 + 最近记录）。
- 共用零依赖 Node CLI：`.agents/skills/feat-list/scripts/harness.mjs` → `list / show / next / add / edit / progress`。
- 放 `.agents/skills/`（进 git，DSH 会扫）；`.dsh/` 被 gitignore 且 worktree 里没有。
- 验证：`node --check`；mktemp 临时副本上 list/show/next/progress、add/edit 的通过与拒绝路径（缺依赖 exit 1、done 无 evidence exit 1）、`--json` 可解析；DSH catalog 出现 4 个 skill；`./harness/init.sh --quick` 通过（编译 + web/mobile typecheck；cargo test/e2e 未跑，阶段策略）。
- 已用新 CLI 记 feat-031（done，2026-12-14），`feature_list.json` updated 改成 2026-12-14。
- 未做：progress.md 的 3 份重复头部块没清（progress 命令会去重读并告警）；要不要清待定。
