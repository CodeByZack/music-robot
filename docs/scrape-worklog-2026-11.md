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
  > ⚠️ 2026-11-06 起已改成写 `song_covers` 表（迁移 v10）—— 那之后「库里没有封面列」这句话不再成立。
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

- `GET /api/scrape/batches?limit=20` —— **批次汇总**（一批一行，界面那个列表的数据源）。
- `GET /api/scrape/logs?batch_id=&outcome=&limit=` —— 逐曲刮削记录。
- `PATCH /api/songs/{id}` —— **只改数据库，不碰文件**（应用层真相）。
  写文件仍然是 `PATCH /api/songs/{id}/tags`，两者是两层。
  字段类型是**严格**的（`{"track":"三"}` 直接 400）：拖到写入时才失败会变成「保存成功但数字没了」。
  `artists` / `genres` 收的是**一整串**（库里就这么存），不收数组 —— 拆分会把
  「Earth, Wind & Fire」拆坏。

### 插件抗抖：网络抖动不再冒充「插件坏了」（2026-11-04）

- 症状：某一批里 14 首都记成 `netease：插件报错（INTERNAL）：插件内部错误`，看起来像
  整个插件废了。单独拿同一首歌手动跑插件却是 0.95 命中 —— 说明只是抖了一下。
- **两个真 bug**（netease）：
  1. `const best = ranked[0]; if (best.conf < HIT)` —— `ranked` 可能为空（候选全被
     歌名闸门剔掉），空数组是 `undefined.conf` → TypeError → INTERNAL。另外三个插件
     早就写了 `!best` 判空，只有 netease 漏了。现在与「搜不到」同口径：`confidence 0.1`。
  2. 第一次搜索没有 try/catch：连接重置 / 5xx / 非 JSON 全都会冒到最外层，被统一报成
     INTERNAL。现在包一层 `resilient()`（**重试一次**），仍失败就按类别返回
     `RATE_LIMITED / TIMEOUT / NETWORK` + 真实原因。限流单报很重要：服务端收到
     `RATE_LIMITED` 会给这个插件记冷却，后面几十首直接跳过，而不是每次傻等超时。
- 四个网络插件（netease / qq / kugou / itunes）都加了同一套 `resilient + classifyNetError`，
  各自 selftest 加了分类断言。它们是**单文件守护进程**，所以是复制而不是共享 —— 这是协议约定。
- 验证方式（可复现）：把 `{"song":{"title":"林俊杰"}}` 发给 netease.js —— 搜索能搜到 10 条，
  但歌名都对不上，正好走空候选那条路。修前是 INTERNAL，修后是 `ok:true confidence:0.1`。

### 刮削记录改成「一批一行」（2026-11-04）

- 以前设置页里是一个逐曲日志的流水账（`最近刮削记录（100）`），一屏几十上百行，
  看不出「这一批整体怎么样」—— 用户原话「像日志一样」。
- 现在：**一批一行**（时间 · 总数 · 命中 · 未命中 · 跳过 · 用时），点开才拉逐曲明细；
  明细里**先只列没刮到的**，命中的折起来；「跳过」单独一组（它不是失败，混进去数字会对不上）。
- 新接口 `GET /api/scrape/batches?limit=20` —— 聚合在 SQL 里做（`GROUP BY batch_id`），
  不要让前端拉 1000 行日志自己算四组计数。逐曲明细仍是 `GET /api/scrape/logs?batch_id=`。
- 批次开始时间从 `batch_id` 里解析（`scrape-<毫秒>-<序号>`），比「第一条日志的时间」准。

### 编辑页改成「以数据库为准」（2026-11-04）

- 路由 `/songs/:id/tags` → `/songs/:id/edit`，标题「编辑歌曲信息」。
> ⚠️ 2026-11-06 之后：主按钮改名「保存」、右栏撤掉（同步变成顶栏按钮 + 弹窗）。
> 下面这段描述的仍是当时的形态，保留作历史记录。

- 表单**读 `GET /api/songs/{id}`**（库），主按钮「保存到数据库」走 `PATCH /api/songs/{id}`，
  保存后列表 / 详情 / 搜索立刻变，**磁盘一个字节都不动**。
- 文件变成**另一个显式动作**：右栏「同步到文件」= 预览差异（dry_run）→ 写入文件，
  备份开关也挪到这里。写的东西由**数据库当前值**推出，不是表单里那份没保存的草稿 ——
  表单脏的时候同步按钮是禁用并给出理由的。
- 同步**只写有值的字段**，不会去清空文件里多出来的东西（补写，不是镜像）。
- 文件里没有封面、缓存里有 → 同步时把缓存那张一起写进 APIC（只入库的刮削就是这种状态）。
- 数据库里没有的列（作曲 / 注释 / 音轨总数 / 碟号总数）在同步栏里**只读列出**，
  不假装能改，也不参与同步 —— 否则「同步」就是盲写。

## 当前状态

```
Rust: 688 通过 / 0 失败 / 0 警告
API 脚本: 267 通过 / 0 失败
E2E: 9 通过 / 0 失败（整套跑，25～40s）
schema 版本: 9
插件: itunes / kugou / musicbrainz / netease / qq（各 selftest 全过）
后端: ./target/debug/music-robot serve --host 127.0.0.1 --port 8080
```

## 没做完 / 已知问题

| 项 | 说明 |
|---|---|
| 编辑页不能再改文件里的独有字段 | 作曲 / 注释 / 音轨总数 / 碟号总数在 `songs` 表**没有列**，现在只能看不能改。要改得加 4 列（迁移 + repo + 扫描 + 刮削四处），暂时没做。 |
| 封面组件不重试 | 先 404 过的行不会自己重来，刷新才恢复。可在 `onError` 里带 `?v=` 重试一次。 |
| 插件顺序不能拖 | 现在是硬编码优先级表，要拖动得加 `server_settings` 存顺序 + `PUT /api/plugins/order`。 |
| musicbrainz 基本没封面 | Cover Art Archive 需要 release mbid，而 recording 搜索返回的 releases 被截断，`releaseOf` 几乎恒为空。 |
| **扫描会用文件覆盖数据库** | 文件 mtime/size 变了就 `update_tags` 覆盖 18 列（含刮削补的标题和歌词）。拆分真相层后必须加冲突检测。 |
| 「未命中」为什么分 failed / error | 批次的 `failed` 只算「所有插件都没到阈值」，`error` 是过程故障（插件崩溃、写库失败）；界面上「未命中」= failed + error。插件侧网络抖动已改成 `NETWORK/TIMEOUT/RATE_LIMITED`，不再冒充 INTERNAL。 |
| ~~E2E 两条用例整套跑会挂~~ | 已修（2026-11-04）：① `flow-04` 先等正在跑的刮削结束，批量刮削改用「强制重刮全部」（队列可能是空的，`pending=0` 时按钮恒禁用）；② 插件开关在 `重新加载` 之后必须**等那次 GET 回来**再点，否则点在被替换的节点上，请求根本不会发出（trace 里只有 GET、没有 PUT）——两处都写在用例注释里。 |

## 关键概念（别搞混）

```
数据库   songs 表，应用层的真相：列表 / 详情 / 搜索 / 播放都读它
文件     磁盘上的 APIC / TIT2 / USLT —— 现在只有「同步到文件」才会碰
封面缓存 covers/{id}.img，封面不在数据库里（图太大），只能在这或文件里
```

「只入库」刮削之后，数据库和缓存往前走了，**文件原地不动**。
这是模式本身的性质，不是 bug —— 所以编辑页默认显示库里的值，
文件那一侧要看差异得点「预览差异」。

## 踩过的坑（都会再踩一次）

- `cargo test` 报 `linking with cc failed` + "You have not agreed to the Xcode license" →
  跑一次 `sudo xcodebuild -license accept`，跟代码无关。
- 插件里**二进制下载绝不能走字符串**：`setEncoding(utf8)` 会吃掉 `0xFF`。
- 插件写封面要用 `req.work_dir` 的绝对路径，相对路径会落到进程 CWD。
- `Buffer.from(t, 'binary')` 只在别人已经设了 utf8 解码时出现，是坏味道。
- 改 `songs` 表列数时，`INSERT` 的占位符个数要一起改（报错是运行时的 "N values for M columns"）。
- 删列漏了 `scrape.rs` 里手写的 `claim_song` SQL（不在 `db/repos` 里，grep 容易漏）。
- **`scripts/api_test.mjs` 必须在开头关掉「扫描后自动刮削」**（`after_scan` 默认 true）。
  不然扫描一完成后台就自己起一批，脚本那次手动 `POST /api/scrape` 撞上单例锁拿 409，
  连带 4 条断言挂掉。E2E 的 `flow-04` 也有同一个坑，处理方式一样。
