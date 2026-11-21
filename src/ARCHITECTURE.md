# src —— Rust 后端架构

一个二进制，两种入口：**CLI**（`music-robot read|write|scan|serve…`）和 **HTTP**（`serve`）。
两者共用同一套 `service` / `tag` / `db`，没有第二份实现。

**边界**：这里只有后端。界面在 `apps/web`，跨端共享的 TS 在 `packages/core`。

## 文件地图

```
src/
├── main.rs          程序入口：解析 argv → 分发到 cli
├── lib.rs           模块出口（14 个 pub mod）
├── config.rs        配置：默认值 / 环境变量 / 文件 / 命令行（约 1600 行）
├── fs.rs            路径安全：基于 canonicalize 的逃逸判定 + 落盘辅助
├── storage.rs       数据目录布局：库、封面、转码缓存、插件目录、jwt.secret
├── logger.rs        日志级别与输出
├── serverlog.rs     服务端事件日志（落文件、可轮转）
├── scanner.rs       目录遍历 + WalkStats（is_suspicious / may_prune 的判据在这）
├── audio/           4 个：cover（内嵌封面提取）、stream（Range）、transcode（ffmpeg）、mod
├── cli/             10 个：args / io / read / write / blank / scan / wash / doctor / serve / mod
│                    —— 全部 run(argv, io) -> i32，不 exit、不写死 stdout
├── db/              SQLite 层
│   ├── pool.rs          连接池（RAII 借出 / 归还）
│   ├── migrations.rs    最新 schema 的唯一事实来源（开发期不做增量迁移）
│   ├── models.rs        14 张表的结构体与枚举（不含 SQL）
│   └── repos/           12 个仓储，一表一个（+ mod.rs）
├── plugin/          插件宿主 6 个：manifest（清单）· protocol（stdio JSON）·
│                    registry（扫描排序）· pool（进程池）· sandbox（镣铐）· error · mod
├── server/          axum 框架层
│   ├── mod.rs           组装与启动分开；同步阻塞铁律写在这里
│   ├── auth.rs          JWT + argon2id + 鉴权中间件与提取器
│   ├── jobs.rs          后台长任务：单例锁 + 状态快照
│   ├── state.rs         AppState（池 + 配置 + 句柄）
│   ├── error.rs         统一错误形状 { error: { code, message, details } }
│   ├── plugins.rs / plugin_admin.rs   插件管理
│   ├── library_roots.rs 库根解析与校验
│   ├── fetch_progress.rs 下载进度
│   ├── auto_scan.rs     定时扫描
│   ├── web.rs           内嵌前端资源（build.rs 生成）
│   ├── tests.rs         这一层的测试
│   └── routes/          12 个路由模块（+ mod.rs）
├── service/         跨模块编排 5 个：library（扫描）· scrape（刮削）· tag_edit（改标签）·
│                    fetch（下载）· ad_text（广告词清洗）
├── tag/             标签引擎（全自研，无第三方标签库）
│   ├── read/            11 个：id3v1 · id3v2 · flac · wav · apev2 · dispatch · probe ·
│   │                    native_probe · gbk_sniff · metadata · warnings
│   └── write/           6 个：atomic · intent · id3v2_editor · mp3_writer · flac_writer · wav_writer
└── watcher/         文件监听 5 个：watch · classify · suppress · inotify_poc（测试用）· test_support
```

## 依赖方向

```
        CLI  ─┐                ┌─ HTTP (server/routes)
              ├→ service ──┐  │
              │             ├──┴→ db / tag / audio / fs / storage
              └─────────────┘
```

`cli` 与 `server` 是平级入口，**互相不调用**；两者都只能往下走（service → db/tag）。
反向依赖（db 调 service、tag 调 server）一律不许 —— 那会绑死可测试性。

## 不能破的

1. **`server` 不写业务**：只解析、校验、调 service、拼响应。
2. **同步阻塞不进 async handler**：短阻塞用 `spawn_blocking`（`routes::library::run_db`），
   长任务交 `jobs` 起独立 OS 线程并立刻返回 202。
3. **标签写入必须原子 + 完整性校验**，失败保持原文件不动。
4. **数据库只软删除**，`purge` 会级联清掉歌单、收藏、历史。
5. **扫描可疑（根读不到 / 树不完整 / 0 文件）→ 整轮不标记删除**。
6. **生产路径不写 `unwrap` / `expect` / `panic!`**。

## 改之前先读

- 动数据库 → `db/mod.rs` 头注释（软删除、时间戳、repos 取 `&Connection`）
- 动 HTTP → `server/mod.rs` 头注释 + `server/auth.rs` 的安全六条
- 动扫描 → `service/library.rs` 头注释的判定表与安全不变式
- 动插件 → `plugin/registry.rs`（顺序与容错）+ `plugin/sandbox.rs`（镣铐顺序）
- 动标签 → `tag/write/atomic.rs` + `tag/read/id3v2.rs`

## 验证

```bash
./harness/init.sh --quick      # 编译
timeout 900 cargo test         # 11 个集成测试 + 单元测试（依赖 fixtures/）
```
