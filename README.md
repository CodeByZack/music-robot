# music-robot

**自托管的音乐服务器**（Rust）—— 把散落各处的音乐目录扫进库，提供检索、流式播放、按需转码、封面、歌单、播放历史与点歌，外加一套**插件化刮削**子系统。

标签读写层（ID3v2 / ID3v1 / FLAC / WAV / APEv2）**全部自研**，不使用 lofty、id3 等任何第三方标签库。

```
CLI ──┐
      ├─→ 标签引擎 (src/tag)  ← 自研读 / 写 + 原子替换 + 音频 hash 校验
HTTP ─┘        ↑
         扫描入库 / 去重 (src/service)
               ↑
         SQLite (rusqlite)     插件宿主 (src/plugin) → 不可信子进程
```

---

## ⚠️ 项目状态：后端完成，前端骨架已跑通

> **要接着开发 / 交给别的 agent？先读 [`AGENTS.md`](AGENTS.md)，再读 [`docs/design.md`](docs/design.md)** ——
> 不能破的规矩在 AGENTS.md；界面规则、令牌与实测数字在 design.md。

28 步实施计划与全部架构设计记录在画布 **[`docs/music-server-architecture.excalidraw`](docs/music-server-architecture.excalidraw)**（用 [Excalidraw](https://excalidraw.com) 打开）。当前进度见下表。

| 层 | 状态 |
|---|---|
| 标签引擎（读 / 写）· CLI（7 个子命令） | ✅ |
| 扫描入库 · 多根去重 · 路径沙箱 | ✅ |
| 插件宿主（清单 / 协议 / 进程池 / 沙箱） | ✅ |
| HTTP 服务（**53 条路径 / 83 个操作**） | ✅ |
| 认证（JWT HS256 + argon2id）· 后台长任务 | ✅ |
| 流式播放（Range）· 按需转码 · 封面 | ✅ |
| 歌单 · 播放历史 · 收藏 · 设置 | ✅ |
| 点歌请求 | ✅ |
| **Web 前端（Vite + React，16 个页面跑真数据）** | ✅ |
| 移动端（Expo，消费端 11 屏） | ✅ 11 屏接真 API；iOS 模拟器构建 / 首页 / 播放页已跑通 |
| 文件整理（按标签重命名 / 移动） | ❌ 未开始 |
| 发布工程（本地打包 / Makefile / Logo / 飞牛 fpk） | ✅ |

> 发布还剩 GitHub Actions / Releases 与 fpk 应用签名（feat-016）；本地打包、产物结构与校验见 [`deploy/README.md`](deploy/README.md)，飞牛打包见 [`deploy/fpk/README.md`](deploy/fpk/README.md)。
> 移动端代码在 [`apps/mobile`](apps/mobile)（Expo SDK 58 + Expo Router）；设计见
> [`docs/mobile-design.md`](docs/mobile-design.md)（可交互原型 + 19 张截图）。

### 一个已知缺口（不是 bug）

1. **MusicBrainz 插件的 `album` 几乎永远为空，这是刻意的。** 搜索接口返回的 `releases` 是截断的，补一次 lookup 反而会把「别人的再版」当成用户的原专辑写进库。插件的选择是**留空**（协议里字段缺省 = 不修改）。

---

## 特性

### 标签引擎（`src/tag/`，全自研）

- **读**：ID3v2（含 USLT / APIC / TXXX / unsync / 三版本帧头）· ID3v1（148 项流派表）· FLAC（Vorbis Comment + PICTURE）· WAV（LIST INFO + 内嵌 id3 chunk）· APEv2 · ffprobe 双通道
- **写**：MP3 局部编辑（**保留未知帧**）· FLAC 键级局部编辑 + PICTURE 重建 · WAV INFO 子项级编辑 + RIFF size 重算 · `atomic_replace` 原子替换 + **裸音频 hash 校验**
- **告警检测**：广告词 / GBK 乱码 / ID3v1 垃圾尾 / 非白名单帧

### CLI

`read` · `write` · `blank` · `scan` · `doctor` · `wash` · `serve`

全部实现为**返回退出码的纯函数**（`run(argv, io) -> i32`），不 `exit()`、不写死 stdout —— 所以测试可以直接在内存里调，服务端也能直接复用。

退出码约定：`0` 成功 / `1` 运行期失败 / `2` 用法错误；`wash` 为 `0` 全部 applied / `1` 有 failed。

### 服务端

- **认证**：JWT HS256（拒绝 `alg:none`）+ argon2id 口令哈希 + `require_auth` 中间件 + admin 守卫
- **后台长任务**：单例锁（并发触发恰好 1 个成功、其余 409），扫描 / 刮削跑在独立 OS 线程
- **播放**：HTTP Range 流式 + 按需 ffmpeg 转码 + 磁盘缓存（启动时清理过期缓存）
- **隔离**：历史 / 收藏 / 设置**全部按登录用户隔离**，`user_id` 只来自令牌，绝不从请求体或查询串读取

### 插件子系统

插件是**单文件 `.js` 脚本**（`plugins/<kind>/<名字>.js`；`.py` / `.sh` 暂时不收）；需要带附属文件时做成**目录形式**（`plugins/<kind>/<名字>/plugin.js`，入口由清单自动识别，`yt-dlp` 就自带 `bin/yt-dlp` 这个 34 MB 的二进制）。运行时为**不可信子进程** —— 不做嵌入式 JS / WASM / .so。

- 命令由扩展名推断（`.js → node`），**唯一外部依赖是 Node.js 运行时**：fpk 安装时经 `install_dep_apps = nodejs_v24` 自动拉取，`cmd/main` 启动时把 `/var/apps/nodejs_v*/target/bin` 补进 PATH（fnOS 不会替你加）。无声明式 YAML
- 上传：**刮削只收单文件**；**下载源两种都行**（单文件，或整文件夹——带 `bin/` 的 yt-dlp 用后者）。目录上传是浏览器逐文件传到 `<plugins>/.drafts/`，确认后整体 `rename` 成 `<kind>/<id>/`，不用 zip、不会留下半个插件
- 协议：stdin/stdout 一行一个 JSON（`protocol: 1`），响应必须原样回显 `action`，诊断信息一律走 stderr
- 沙箱：`setsid` + 6×`setrlimit` + `NO_NEW_PRIVS` + `PDEATHSIG` + 降权
- 尝试顺序在界面上**拖动**决定（存数据库），默认 `netease → qq → kugou → itunes → musicbrainz`、命中即停
- 开箱即用的真插件是 `plugins/scraper/musicbrainz.js`；`plugins/examples/` 里那两个是**假数据示例**
  （写死「示例歌手」），只给测试当夹具，不参与你的刮削
- **`musicbrainz.js` 优先从文件名解析「歌名-歌手」**，解析不出来才用标签 ——
  盗版资源的标签常被塞广告（`公众号：阿乐资源库`），拿它去查必然查不到，文件名反而干净。
  查询用「歌名+歌手」，查不到才退回「只查歌名」；候选还要过一道闸（歌手或时长至少一个
  对得上）才认，**宁可漏也不写错**

> ⚠️ **刮削会直接改写你的音乐文件，且没有撤销。**
> 命中后按插件给的标签**覆盖**原文件（`atomic_replace` 保证「中途失败原文件完好」，
> 但一旦成功就是新文件了），DB 里的旧值也一起被覆盖。**没有 `.bak`、没有 dry-run、没有确认框**，
> `POST /api/scrape` 不给 body 时一调就是全库 pending 队列（可以传 `song_ids` 只听点名的几首，但**没有「只入库不写文件」这个档位**）。
> 先拿几首**副本**试插件，确认它写出来的标签是你想要的，再对真库下手。
> 每次刮削都会逐曲写日志（`[scrape]`），含**改动明细**：
> `曲目 3 命中：插件 musicbrainz（confidence 0.92）改动 2 处：歌手「公众号：阿乐资源库」→「白小白」；…`
> —— 文件被覆盖后，这行日志是唯一能还原「改了什么」的地方，**别关 info 级日志**。
> 想知道**插件到底收到什么、回了什么**，用 `MR_LOG_LEVEL=debug` 起服务，日志里会有
> `调用插件 <名>：{请求 JSON}` 与 `插件 <名> 返回：{响应 JSON}` 成对的行。

---

## 快速开始

### 构建

需要 Rust stable（edition 2021，实测 1.98.1）。

```bash
cargo build --release
# 产物：target/release/music-robot
```

> 首次编译较慢：`rusqlite` 走 bundled、会从 C 源码编译 SQLite 静态库（不依赖系统开发库和 pkg-config）。

### CLI 试一下

```bash
B=./target/release/music-robot

$B -h
$B read   "song.mp3"                       # 查看标签（表格 + 告警）
$B read   "song.flac" --json               # ⚠️ --json 要放最后，见下方「已知行为」
$B scan   ./music                          # 批量分级：ok / warn / rejected / broken
$B doctor ./music                          # 环境自检 + 全库体检（只读）
$B write  "song.mp3" --title 新标题 --preview   # 只算差异，不落盘
$B wash   ./music --unset comment --bak --apply # 批量清洗，写前备份
```

`wash` 默认是 **preview**（只打印将执行的剧本），加 `--apply` 才落盘。

### 起服务

```bash
# 一个变量都不用设也能起来：自动建数据目录、生成 JWT 密钥、监听 8080
./target/release/music-robot serve --host 127.0.0.1 --port 18099

# 想指定数据放哪 / 曲库在哪时：
#   MR_DATA_DIR=/srv/music-robot ./target/release/music-robot serve
#   MR_MUSIC_DIR=/volume1/Music ./target/release/music-robot serve

curl -s localhost:18099/healthz               # 顺带看插件加载情况
```

配置加载顺序：**内置默认值 → 配置文件 → `.env` → `MR_*` 环境变量 → 命令行**。变量未设置 = 不动；设置成空白串会**直接报错**（早失败好过静默用半截配置）—— 唯一的例外是 `MR_MUSIC_DIR`，空串按「没设」处理。

`.env` 由 [`dotenvy`](https://crates.io/crates/dotenvy) 在 `serve` 启动时读取（当前目录及父目录），且**不覆盖已存在的变量** —— 所以真环境变量总能压过 `.env`，临时覆盖不用改文件。

| 环境变量 | 作用 | 默认值 |
|---|---|---|
| `MR_DATA_DIR` | 全部数据（数据库 / 缓存 / 封面 / 日志 / 插件 / 密钥）都在这一个目录下 | `~/.local/share/music-robot`（无 `HOME` 时 `./.data`） |
| `MR_MUSIC_DIR` | 音乐文件夹。只种一次初值，之后以设置页为准 | 空（启动后到设置页加） |
| `MR_JWT_SECRET` | JWT 签名密钥 | 空 → 首次启动自动生成到 `<MR_DATA_DIR>/jwt.secret`（0600） |
| `MR_LOG_LEVEL` | 日志级别 `error`/`warn`/`info`/`debug`/`trace`（写错启动即报错） | `info` |

数据目录内部固定分层（不再各给一个变量）：

```
<MR_DATA_DIR>/
├── music.db        # 数据库
├── covers/         # 封面缓存
├── transcode/      # 转码缓存
├── logs/           # 日志
├── plugins/        # 插件（启动时自动建好）
│   ├── scraper/    #   刮削插件（单文件 *.js，kind = scraper）
│   └── provider/   #   下载源插件（yt-dlp/ 是目录形式，带 bin/）
└── jwt.secret      # 自动生成的签名密钥
```

完整带注释的模板见 [`env.example`](env.example)。


### 起前端（PC 页面）

后端跑起来**只**提供 API，界面在 `apps/web`（Vite + React）。两个进程，两个端口：

```bash
# ① 后端 —— 必须在 8080，前端 dev 代理写死了这个地址
cp env.example .env          # serve 会自动读当前目录的 .env，不用 source
vi .env                      # 可选：想换数据目录 / 曲库位置才需要改
./target/release/music-robot serve --host 127.0.0.1 --port 8080

# ② 前端（另开一个终端，仓库根）
pnpm install                 # 必须用 pnpm：workspace 里用的是 workspace:* 协议，npm 解析不了
pnpm --filter @music-robot/web dev --host 127.0.0.1
# → http://127.0.0.1:5173
```

> 嫌两个终端麻烦：仓库根 `make dev` 一条命令把后端和 Vite 一起拉起来（Ctrl-C 两边都停）。
> `make`（不带参数）会列出全部快捷命令，包括打包 `make package`。

**第一次登录前要先建号**：`POST /api/auth/register` **只在库空时可用**，建出来的第一个用户就是 admin。

```bash
curl -X POST localhost:8080/api/auth/register -H 'content-type: application/json' \
  -d '{"username":"me","password":"至少八位"}'
# → 201 {"user":{"id":1,"role":"admin",...}}
```

（之后再加人走 `POST /api/admin/users`，带 admin 的 token。登录后到**设置页点「重新扫描」**才会入库。）

手边没有音乐也能看界面：把 `MR_MUSIC_DIR` 指到仓库自带的 `fixtures/`（9 个真音频文件，扫进去 8 首），扫一下就有内容了。

**踩坑速查**

| 现象 | 原因 |
|---|---|
| 注册返回 **500 `AUTH_NOT_CONFIGURED`** | 数据目录不可写（密钥落不了盘）。日志里搜「JWT 密钥」 |
| 扫描「完成：遍历 0」，库是空的 | 设置页里的曲库根指错了。**目录不存在不会启动失败**，启动日志里搜「曲库根不存在」 |
| 前端 404 / 请求全挂 | 后端不在 **8080**（`apps/web/vite.config.ts` 的代理目标写死了；改那一行也行） |
| `pnpm install` 报 `workspace:*` | 用了 npm/yarn。这个仓库只支持 pnpm |
| `http://127.0.0.1:5173` 连不上但 `localhost:5173` 能开 | 没加 `--host`。Vite 默认只绑 `localhost`，这台机器上解析成了 `[::1]`，IPv4 就没监听 |

---

## HTTP API

共 **53 条路径 / 83 个操作**，与 [`src/server/routes/mod.rs`](src/server/routes/mod.rs) 一一对应。除公开组外全部要求 `Authorization: Bearer <token>`。

| 分组 | 路径 |
|---|---|
| 公开 | `GET /healthz` · `POST /api/auth/login` |
| 引导 | `POST /api/auth/register` —— **仅库空时可用**（首个注册成为 admin），之后 403 |
| 认证 | `GET /api/auth/me` · `POST /api/auth/logout` · `GET /api/auth/status` · `GET\|POST /api/admin/users` · `GET /api/admin/ping` |
| 曲库 | `GET /api/library` · `GET /api/library/stats` · `PUT /api/library/roots` · `GET /api/albums` · `GET /api/albums/{id}` · `GET /api/artists` · `GET /api/artists/{name}` · `GET /api/search` |
| 歌曲 | `GET\|PATCH /api/songs/{id}` · `GET\|PATCH /api/songs/{id}/tags` · `GET /api/songs/{id}/tags/cover` · `GET /api/songs/{id}/cover` · `POST /api/songs/{id}/scrape` · `PATCH /api/songs/{id}/scrape-status` · `GET\|POST /api/songs/{id}/reports` |
| 任务 | `POST /api/scan` · `GET /api/scan/{batch_id}` · `POST /api/scrape` · `GET /api/scrape/{batch_id}` · `GET /api/scrape/batches` · `GET /api/scrape/logs` · `GET /api/jobs` · `GET\|PUT /api/auto-scan` |
| ↳ 刮削队列 | `POST /api/scrape` body 可选：不给 = pending 队列；`{"mode":"failed"}` = 重刮失败项；`{"song_ids":[1,2]}` = 只听点名的（**已 done 的也能重刮**） |
| 音频 | `GET /api/stream/{id}`（Range · `?format=mp3` 转码） |
| 歌单 | `GET\|POST /api/playlists` · `GET\|PUT\|DELETE /api/playlists/{id}` · `POST\|PUT /api/playlists/{id}/items` · `DELETE /api/playlists/{id}/items/{song_id}` |
| 播放周边 | `GET\|POST /api/history` · `GET /api/history/stats` · `GET /api/favorites` · `POST\|DELETE /api/favorites/{song_id}` |
| 点歌 | `GET\|POST /api/requests` · `PATCH /api/requests/{id}` · `PATCH /api/requests/{id}/meta` · `POST /api/requests/{id}/fetch` · `POST /api/requests/{id}/link` · `GET /api/requests/{id}/candidates` · `GET /api/requests/{id}/fetch-progress` · `GET /api/requests/progress` · `GET\|PUT /api/requests/auto-fetch` |
| 候选 | `GET /api/candidates/{id}` · `PATCH /api/candidates/{id}/tags` · `POST /api/candidates/{id}/approve` · `POST /api/candidates/{id}/reject` · `GET /api/candidates/{id}/audio` · `GET /api/candidates/{id}/cover` |
| 插件 | `GET\|POST /api/plugins` · `POST /api/plugins/reload` · `POST /api/plugins/validate` · `PUT /api/plugins/order` · 草稿（draft）5 条 · `PUT\|DELETE /api/plugins/{file}` · `POST /api/plugins/{file}/probe` |
| 报告 | `GET /api/reports` · `PATCH /api/reports/{id}` |

---

## 设计要点

- **`unwrap` 纪律**：生产路径（`src/`）不写 `unwrap` / `expect` / `panic!`，测试里随便用。口径与复核命令见 git 历史里的 docs/handoff.md §7.5。
- **零第三方标签库**：`encoding_rs`（GB18030 码表）、`sha2`（音频完整性 hash）只作**平台能力补位**，不是标签逻辑外包。`Cargo.toml` 里逐条写了引入理由。
- **服务端读写的唯一入口**：handler 里绝不直接 `std::fs::read`，一律走 `StorageBackend`（内部对每个库根复用 `PathSandbox`，fail-closed 地 canonicalize）。
- **路径沙箱不是权限模型**：它只回答「路径在不在库根下」，不回答「这个用户有没有权限」。多租户隔离靠上层 token/tenant 映射到不同 root。
- **测试哲学：没有变异验证过的「全绿」不算证据。** 写断言前先回答「改坏什么会让它变红」，然后真的改坏一次确认变红。

---

## 测试

```bash
cargo test --lib            # 库用例    561 passed / 0 failed / 1 ignored
cargo test                  # 库 + 全部集成（合计 692 passed / 4 ignored）
node scripts/api_test.mjs # 端到端 API（起临时服务逐条断言，267 项全通过）
node scripts/api_cli.mjs  # 交互式客户端（连已在跑的服务，菜单选功能）
```

`scripts/api_test.mjs` 自带两个防呆：**拒绝跑陈旧二进制**（二进制比源码旧就拒绝运行）、**转码缓存目录已隔离**（不会写脏你的 `~/.cache`）。

> 测试样本 `fixtures/`（86M）不入库。它是真实脏数据样本（广告词 / GBK 乱码 / ID3v1 垃圾尾），重建方式见 git 历史里的 docs/handoff.md §8.3。

---

## 已知行为（**刻意的，不要「修好」**）

这几条看起来像 bug，但属于**破坏性变更**，改动会影响已有用户的脚本与预期：

| 现象 | 原因 |
|---|---|
| 纯文本冒充 `.mp3` → `scan` 判 `ok` | MP3 是 sync-marker 格式，没有帧也合法 |
| `read --json <file>` 中 `--json` 会吃掉后面的文件 | 参数解析规则：下一个参数不以 `--` 开头即取值。正确写法 `read <file> --json` |
| `wash` 对「文本冒充 mp3」执行 blank 会改写文件 | `scan`「可解析」与 `wash`「可处理」之间的语义缝隙 |

---

## 文档

| 想看什么 | 去哪 |
|---|---|
| **架构 / 数据库 / 插件协议 / 28 步计划** | 画布 [`docs/music-server-architecture.excalidraw`](docs/music-server-architecture.excalidraw) |
| **界面规则**（设计令牌、组件、布局、动效） | [`docs/design.md`](docs/design.md) |
| 依赖为什么引、能不能不引 | [`Cargo.toml`](Cargo.toml) 的注释 |

> 架构设计**不在 markdown 里**，全在画布。要看设计看画布。

---

## 许可

双许可 **[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE)**。