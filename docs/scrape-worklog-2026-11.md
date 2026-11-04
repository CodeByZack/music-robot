# 刮削链路改造记录（2026-11）

> 接手的人先读 [`AGENT-HANDOFF.md`](../AGENT-HANDOFF.md) 了解项目全貌。
> 这份只记 2026-10-23 ～ 11-04 这轮围绕「扫描 / 刮削 / 元数据真相」的改动。

## 做完的（按主题）

### 扫描

- **两阶段**：先遍历目录收路径拿 total，再逐个处理。以前流式边遍历边处理，
  总数永远未知，进度条只能是跑马灯。
- **实时进度源**：`claim_scan` 以前传 `None`，整个扫描期间 `done` 恒 0、结束时一次性跳满
  （用户报的「卡在 0 然后突然 64 全完成」）。现由 `ScanProgress`（AtomicUsize）喂数。
- **文件名兜底**：ID3 缺 title/artist 时从文件名解析（去轨道号 → 按第一个 `-` 切）。
  默认「标题-歌手」，**不猜方向** —— 库里同时存在两种顺序，猜错比不填更糟。

### 刮削

- **自动刮削**：扫描成功后自动起一批（手动 / 定时两条路共用 `scrape_pending_in_background`）。
  固定只入库、只跑 pending、已有批次在跑就跳过。开关 `config.scrape.after_scan`，
  落 `server_settings`（键 `scrape.after_scan`），界面可关。
- **插件顺序**：从「文件名升序」改成优先级表 `netease → qq → kugou → itunes → musicbrainz`。
  ⚠️ 踩坑：第一版拿文件名 `netease.js` 和表里的 `netease` 比，一个都没匹配上。
- **删掉 kuwo**：`web_albumpic_short` 只在部分结果里有值，封面覆盖率太低。
- **日志**：新增 `scrape_logs` 表（逐曲 outcome / plugin / confidence / detail JSON），
  保留最近 20 批，`GET /api/scrape/logs` 可查（连 songs 拿标题）。
  同时删掉 `songs.scrape_error`（只写不读，迁移 v9）。

### 结果清洗

- **歌词**：识别 `[mm:ss]` 与 `[h:mm:ss]` 两种时间轴；带时间轴的进 `timed_lyrics`，
  同时留一份剥掉标签的纯文本。`[ar:] [ti:] [hash:]` 等元数据行一律丢弃。
- **封面**：只入库模式写 `covers/{id}.img`（库里没有封面列，不落缓存等于抓了就丢）。
- **qq.js 封面二进制损坏**：`setEncoding(utf8)` + `Buffer.from(str,binary)` 把 JPEG 头
  `FF D8 FF` 变成 `D8 FF` → 嗅探失败 → `application/octet-stream` → 浏览器不渲染。
  改成收集 Buffer 再 concat。kugou 也补了封面（搜索项 `Image`，`{size}` 换 480）。

### 前端

- 侧边栏底部**全局刮削指示器**：只显示「刮削中 12/75」+ 进度条，结束 ✓ 3 秒消失。
  数据来自已有的 `GET /api/jobs`，2 秒轮询，非管理员 403 直接吞掉。
- 设置 → 刮削：**最近刮削记录**（折叠），逐曲显示插件/置信度/改动明细/尝试过程；
  新增「强制重刮全部」「只重刮失败项（N）」。
- 设置页把「音乐库」与「刮削」**合并成一节**（扫完想看待刮削数不用点两次导航）。
- 专辑页显示封面（取专辑里最早入库那首的 `/cover`），失败退回 ♪。
- 字体换自托管 DM Sans，标题 26 → 30px。
- 编辑页在文件无内嵌封面时**回退显示缓存封面**。

### 新接口

- `GET /api/scrape/logs?batch_id=&outcome=&limit=` —— 逐曲刮削记录。
- `PATCH /api/songs/{id}` —— **只改数据库，不碰文件**（应用层真相）。
  写文件仍然是 `PATCH /api/songs/{id}/tags`，两者是两层。

## 当前状态

```
Rust: 680 通过 / 0 失败 / 0 警告
schema 版本: 9
插件: itunes / kugou / musicbrainz / netease / qq（各 selftest 全过）
后端: ./target/debug/music-robot serve --host 127.0.0.1 --port 8080
```

## 没做完 / 已知问题

| 项 | 说明 |
|---|---|
| **编辑页还没切到 DB** | 后端 `PATCH /api/songs/{id}` 已就绪，前端仍读文件（`GET /tags`）。见下节。 |
| 封面组件不重试 | 先 404 过的行不会自己重来，刷新才恢复。可在 `onError` 里带 `?v=` 重试一次。 |
| 插件顺序不能拖 | 现在是硬编码优先级表，要拖动得加 `server_settings` 存顺序 + `PUT /api/plugins/order`。 |
| musicbrainz 基本没封面 | Cover Art Archive 需要 release mbid，而 recording 搜索返回的 releases 被截断，`releaseOf` 几乎恒为空。 |
| **扫描会用文件覆盖数据库** | 文件 mtime/size 变了就 `update_tags` 覆盖 18 列（含刮削补的标题和歌词）。拆分真相层后必须加冲突检测。 |
| E2E 两条用例整套跑会挂 | `flow-01` / `flow-04` 单独跑能过，整套跑有顺序耦合。 |

## 编辑页改成 DB 为准：下一步怎么做

1. 页面读 `GET /api/songs/{id}`（库）而不是 `GET /api/songs/{id}/tags`（文件）
2. 提交走 `PATCH /api/songs/{id}`
3. **保留**「同步到文件」按钮（内部仍调 `/tags` 的写入流程），否则改完库没法落盘
4. 「改动预览」「写入前备份」跟着移到「同步到文件」那边
5. 建议保留一个只读的「文件实际值」对照 —— 否则「同步到文件」是盲写

## 关键概念（别搞混）

```
文件     磁盘上的 APIC / TIT2 / USLT，编辑页以前读的就是它
数据库   songs 表，应用层的真相（列表、详情）
封面缓存 covers/{id}.img，封面不在数据库里（图太大），只能在这或文件里
```

「只入库」刮削之后，数据库和缓存往前走了，**文件原地不动** ——
所以列表有封面有专辑、编辑页却说没有。这是模式本身的性质，不是 bug。

## 踩过的坑（都会再踩一次）

- `cargo test` 报 `linking with cc failed` + "You have not agreed to the Xcode license" →
  跑一次 `sudo xcodebuild -license accept`，跟代码无关。
- 插件里**二进制下载绝不能走字符串**：`setEncoding(utf8)` 会吃掉 `0xFF`。
- 插件写封面要用 `req.work_dir` 的绝对路径，相对路径会落到进程 CWD。
- `Buffer.from(t, 'binary')` 只在别人已经设了 utf8 解码时出现，是坏味道。
- 改 `songs` 表列数时，`INSERT` 的占位符个数要一起改（报错是运行时的 "N values for M columns"）。
- 删列漏了 `scrape.rs` 里手写的 `claim_song` SQL（不在 `db/repos` 里，grep 容易漏）。
