# AGENTS.md

music-robot 是自托管的音乐服务器：Rust（axum + rusqlite + 自研标签引擎）做后端，
React + Vite 做 Web 端。在这个仓库里干活，只需要两件事：**改代码**、**给出可复查的证据**。

## 仓库地图

```
music-robot/
├── AGENTS.md                  # 入口：仓库地图 + 启动路径 + 验证命令（本文件）
├── README.md                  # 怎么跑、现状数字、两个已知缺口
├── Makefile                   # 快捷入口：dev / build / release / package[-平台] / check
├── harness/                   # agent 的状态与验证
│   ├── init.sh                # 唯一验证入口：编译 / 测试 / 类型检查
│   ├── feature_list.json      # 每个 feature 的状态与 evidence
│   └── progress.md            # 本轮做了什么 + 下个会话怎么接
├── src/                       # Rust 后端
│   ├── ARCHITECTURE.md        # ★ 文件地图 + 依赖方向 + 不能破的几条
│   ├── server/                # axum：装配、12 个路由模块、鉴权、后台任务
│   ├── service/               # 业务编排：扫描 / 刮削 / 下载 / 改标签
│   ├── db/                    # SQLite：连接池、schema、12 个仓储
│   ├── tag/                   # 标签引擎：ID3v1/v2 · FLAC · WAV · APEv2（自研）
│   ├── plugin/                # 插件宿主：清单、stdio 协议、沙箱、进程池
│   ├── audio/                 # Range 流、按需转码、封面提取
│   ├── cli/                   # read / write / blank / scan / doctor / wash / serve
│   └── watcher/               # 文件监听（只有 Linux 编译实际循环）
├── apps/
│   ├── web/                   # PC 端界面（Vite + React + Tailwind + shadcn）
│   │   ├── ARCHITECTURE.md    # ★ 页面 / 组件 / 状态的文件地图
│   │   └── src/
│   │       ├── pages/         # 16 个页面（含 settings/ 与 tag-edit/ 子目录）
│   │       ├── components/    # 31 个自研组件 —— 样式定制都在这层
│   │       │   └── ui/        # 22 个 shadcn 底层组件 —— 尽量不改
│   │       ├── lib/           # 请求封装、播放器、分页缓存
│   │       └── adapters/      # 浏览器平台实现（音频、令牌）
│   └── mobile/                # Expo 手机端（13 屏；见 apps/mobile/ARCHITECTURE.md）
├── packages/
│   └── core/                  # 两端共用的 TS（零依赖、零构建）
│       ├── ARCHITECTURE.md    # ★ 边界：这里不出现宿主 API
│       └── src/               # 类型、API、播放队列、标签同步
├── assets/                    # 品牌资产母版（logo.svg → make icons）
├── deploy/                    # 发布产物（不入库）+ fpk/ 飞牛应用包源码
├── plugins/                   # 子进程插件：scraper / provider / examples
├── tests/                     # 11 个 Rust 集成测试（依赖 fixtures/）
├── docs/                      # design.md（界面规则）+ mobile-design.md + 架构画布
└── scripts/                   # dev.sh / package.sh / icons.sh + 手工小工具
```

三份 `ARCHITECTURE.md`（★）是各块的入口：文件地图、依赖方向、不能破的几条。
更细的「为什么」在各文件头注释（尤其 `mod.rs`）；跨层的决策进 `README.md` 或 `docs/design.md`。

## 启动流程

1. `pwd` 确认在仓库根
2. 读完本文件
3. `./harness/init.sh --quick` 确认基线是绿的（首次、或怀疑环境坏了才跑全量）
4. 读 `harness/feature_list.json`，只挑**一个** feature 开工
5. `git log --oneline -5` 看最近改了什么

基线验证红的时候先修基线，不要叠新功能。

**范围**：一次只做一个 feature；不碰与它无关的文件；跨模块的改动先在
`harness/progress.md` 里写清为什么，再动手。

## 当前阶段：功能优先（2026-11 起）

现在在**快速推进功能**，测试统一往后放：

- **必跑**：`./harness/init.sh --quick`（编译 + 前端类型检查）
- **不跑**：`cargo test`、Playwright e2e —— 等功能做得差不多了再统一补
- **但不许假装跑过**：没跑就在 evidence 里写「测试未跑（阶段策略）」，不要含糊成「已验证」
- **改了别人的 spec 要顺手改**：改文案 / 结构 / 路由时，对应的 e2e spec 一起改，别留到以后

这是**当前阶段**的策略，不是永久规则。欠的测试账记在 `harness/feature_list.json` 的 feat-014。


## 验证命令

```bash
./harness/init.sh --quick         # ★ 本阶段唯一必跑：编译 + 前端类型检查
pnpm -C apps/web typecheck        # 只做前端类型检查

# ↓ 功能冻结、进入收尾阶段后再跑
timeout 900 cargo test            # 11 个集成测试（依赖 fixtures/）
cd apps/web && npx playwright test   # e2e —— 仅用户要求时
```

## 定义完成

- 目标行为真的实现了（UI 改动手动点一遍）
- `./harness/init.sh --quick` 通过（编译 + 类型检查）
- `harness/feature_list.json` 的 `evidence` 写**实际跑过的命令**；没跑的写「测试未跑（阶段策略）」
- 仓库能从 `./harness/init.sh --quick` 重新起来

口头「应该没问题」不算证据；文档里的数字要重测再写。
「测试没跑」不算缺陷（本阶段），「说跑过但其实没跑」才算。

## 会话结束

1. 更新 `harness/progress.md`：做了什么、验证结果、下一个动作
2. 更新 `harness/feature_list.json`：状态与 evidence
3. 工作区**留在那里不提交**，等用户发话
4. 留下未解决的坑（比如本轮没跑的测试），写进 harness/progress.md

## 事实去哪找

| 想知道 | 去哪 |
|---|---|
| 怎么跑、现状数字、已知缺口 | [README.md](README.md) |
| 某一层怎么组织的、文件都干嘛 | `src/ARCHITECTURE.md`、`apps/web/ARCHITECTURE.md`、`packages/core/ARCHITECTURE.md` |
| 界面规则（令牌 / 组件 / 布局 / 动效） | [docs/design.md](docs/design.md) |
| 移动端页面怎么设计 / 点开看原型 | [docs/mobile-design.md](docs/mobile-design.md) · `docs/mobile-prototype/` |
| 架构、数据库、插件协议、28 步计划 | [docs/music-server-architecture.excalidraw](docs/music-server-architecture.excalidraw) |
| 当前做到哪、下个会话怎么接 | `harness/feature_list.json`、`harness/progress.md` |
| 依赖为什么引 | Cargo.toml 的逐条注释 |
| 历史决策与踩坑 | git 历史（`docs/handoff.md` 已于 2026-11 移出仓库） |