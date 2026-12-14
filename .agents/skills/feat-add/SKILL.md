---
name: feat-add
description: 给 music-robot 的 harness/feature_list.json 新增一条 feature，自动分配下一个 feat-xxx id、校验依赖与 status、更新 updated 日期。用户说「加个 feature」「新增 feature」「记一条待办」「把这个需求记进 feature list」时使用。
---

# 新增 feature

和 `feat-list` 共用同一个脚本：

~~~bash
node .agents/skills/feat-list/scripts/harness.mjs add \
  --name "文件整理" \
  --description "按标签重命名 / 移动文件" \
  --deps feat-003
~~~

## 步骤

1. 先 `list` 看看已有的，别建重复的。
2. 缺的字段先问用户：`--name`（短标题）、`--description`（做什么 + 为什么）。
   `--deps` 能推断就推断（必须是已存在的 feat id，逗号分隔），推断不了就问。
3. 跑上面的 add 命令。**不要手写 id**——脚本分配下一个 `feat-NNN`（当前最大 + 1），
   并顺手把顶层 `updated` 改成今天。
4. 把新 id 和字段念给用户听（`show <新 id>` 可复核）。

## 默认值 & 选项

- 默认 `status: not-started`、`evidence: ""` —— 一般不要传 `--status` / `--evidence`。
- `--deps` 传空字符串可以不加依赖；不存在的依赖会被脚本拒绝。
- 所有改动都由脚本写回（2 空格缩进的稳定 JSON），别手改 JSON。

## 别做

- 别顺手把 status 设成 in-progress 或改 `active_feature` —— 那是 `feat-edit` 的事。
- 别改别人的 feature；一次只做一件事。
