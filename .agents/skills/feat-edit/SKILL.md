---
name: feat-edit
description: 修改 music-robot 的 harness/feature_list.json 里已有 feature——改 status / evidence / name / description / dependencies，或改 active_feature。用户说「把 feat-0xx 标成 done」「更新 evidence」「改一下 feature」「换 active feature」时使用。
---

# 编辑 feature

~~~bash
node .agents/skills/feat-list/scripts/harness.mjs edit <feat-xxx> [选项]
~~~

| 选项 | 说明 |
|---|---|
| `--status <done\|in-progress\|not-started\|blocked>` | 改状态（必须在 legend.status 里） |
| `--evidence "..."` | 覆盖 evidence |
| `--name "..."` / `--description "..."` | 改名字 / 描述 |
| `--deps feat-001,feat-002` | 换依赖（传 `--deps ""` 清空） |
| `--active` | 把 `active_feature` 设成这个 id（可以单独用） |

## 硬规则

- **标 `done` 必须有 evidence**：改完 evidence 为空时脚本会拒绝。
  所以常用：
  ~~~bash
  node .agents/skills/feat-list/scripts/harness.mjs edit feat-030 \
    --status done \
    --evidence "cargo test --lib server::routes::fetch 3 passed；./harness/init.sh --quick 通过"
  ~~~
  evidence 要写 **实际跑过的命令 + 结果**；没跑的写「未跑（阶段策略）」——不要编。
- 一次只做一个 feature：设成 in-progress 后如果已有别的 in-progress，脚本会警告。
- `updated` 自动变成今天。
- 改完状态，按 AGENTS.md「会话结束」的约定去 `harness/progress.md` 补一条记录（见 `progress`）。

## 步骤

1. `show <id>` 看现状（`list` 找 id）。
2. 跑 `edit ...`。
3. 再 `show <id>` 复核，并告诉用户改了什么。
