---
name: feat-progress
description: 查看 music-robot 的当前进度——active feature、各状态计数、progress.md 的「当前状态」与最近记录。用户说「看下进度」「现在做到哪了」「最近做了什么」「该做什么了」时使用。
---

# 查看进度

两个来源：

- `harness/feature_list.json` —— 机器可读的状态（**权威**）
- `harness/progress.md` —— 叙述（「当前状态」+ 按日期追加的记录）

一条命令把两边都读了（自动去重）：

~~~bash
node .agents/skills/feat-list/scripts/harness.mjs progress
~~~

选项：`--recent 3` 只看最近 3 条；`--json` 给机器读。

## 怎么汇报

1. 先一句：active_feature 是哪个 + 状态，加各状态计数（done / in-progress / not-started）。
2. `progress.md`「当前状态」的要点 + 最近 1–3 条记录的标题。
3. 看到 `⚠` 警告照实转述（重复 / 非法 status / 缺失依赖）。

## 注意

- 「当前状态」段的日期可能比 `feature_list.json` 旧 —— 以 feature_list 为准，并提醒用户。
- `progress.md` 已去重成 1 份（2026-12-14）。如果脚本又报「多份重复头部」，说明又被拼重了——别重贴，先问用户。
- **写记录**（会话结束）：在 `progress.md` 末尾追加一小节：

  ~~~markdown
  ## YYYY-MM-DD · 标题

  - 现象 / 根因 / 改法
  - 验证：实际跑过的命令 + 结果（没跑就写「未跑（阶段策略）」）
  - 下一步 / 坑
  ~~~

  只写实际做过、验证过的事；相关 feature 的状态同步用 `feat-edit`。
