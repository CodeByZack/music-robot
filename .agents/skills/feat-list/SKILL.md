---
name: feat-list
description: 查看 music-robot 的 feature 列表（harness/feature_list.json）——按状态列出全部 feature、看 active_feature、单个 feature 的详情与 evidence、以及依赖已满足的下一个候选。用户说「看下 feature list」「有哪些 feature」「哪些还没做」「feat-0xx 是什么状态」「下一步做什么」时使用。
---

# harness feature 列表（只读）

数据源只有一个：`harness/feature_list.json` —— 顶层的 `active_feature`、`legend`、`features[]`（id / name / description / dependencies / status / evidence）。
别凭记忆回答，先跑命令或读文件。

## 命令

在仓库任意目录都能跑（脚本会自己往上找 `harness/feature_list.json`）：

~~~bash
node .agents/skills/feat-list/scripts/harness.mjs list
~~~

| 需求 | 命令 |
|---|---|
| 全部列表 + 计数 + active | `... list` |
| 只看某个状态 | `... list --status in-progress` |
| 原始 JSON | `... list --json` |
| 单个 feature 详情 | `... show feat-029` |
| 依赖已满足、可以开工的候选 | `... next` |

（`...` 指整条 `node .agents/skills/feat-list/scripts/harness.mjs`。）

## 怎么汇报

- 先一句总览：`done 21 · in-progress 2 · not-started 3`，并点出 `active_feature`。
- 再按状态列 id + 名称；done 很多时可以只报数字，用户要细节再展开。
- 用户问某个 feature：跑 `show`，把 status / dependencies / evidence 讲清楚。
- 看到 `⚠` 警告要照转：比如 status 不在 `legend.status` 里（现状：feat-017 是 `pending`，不合法）。

## 规则（来自 legend）

- 一次只做一个 feature。
- 标 `done` 前必须把实际跑过的命令与结果写进 `evidence`。
- 合法 status 只有 `legend.status` 里的：done / in-progress / not-started / blocked。

## 相关 skill

- 新加 feature → `feat-add`
- 改 status / evidence → `feat-edit`
- 看「现在做到哪了」 → `progress`
