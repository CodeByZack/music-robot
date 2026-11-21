# progress.md —— 进度与交接

> 一个文件管两件事：**这一轮到哪了**（当面看）和**下个会话怎么接**（隔天看）。
> 不再单独维护交接单——两份必然漂移。

## 当前状态

- **最后更新**：2026-11-21 16:45
- **当前 feature**：feat-012 fixtures 可复现（下一个要做）
- **上一项**：feat-013 仓库清理与 harness 重建 —— 已随本轮提交完成
- **分支**：master，本轮改动已提交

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

## 改了哪些文件

- **删除**：`docs/{handoff,e2e-flows,expo-rn-ui-libs-research,scrape-worklog-2026-11,ui-plan-2026-11}.md`
- **移动**：`music-server-architecture.excalidraw` → `docs/`
- **新建**：`AGENTS.md`（重写）、`harness/{init.sh,feature_list.json,progress.md}`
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

1. **feat-012**（下一个）：fixtures 缺文件时跳过而不是 panic；3 个 WAV 收进仓库；重建配方不依赖 /vol1
2. **feat-010**：文件整理（按标签重命名 / 移动）
3. **feat-015**：发布工程 —— 单二进制 → Logo 源资产 → fpk → GitHub Actions
4. **feat-014**：功能冻结后统一补测试（含 e2e）

## 多 agent 扩展点（现在不需要，真并行时再改）

- `feature_list.json` 每个 feature 加 `owner`（哪个 agent）和 `files`（会碰哪些文件）
- 本日志改成**追加式**：一条带 agent 名 + 时间，不覆盖前一条
- 并行时分 `git worktree`；同一时间不许两个 agent 改同一批文件
