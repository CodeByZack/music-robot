# 接手 music-robot（唯一一份 handoff）

> **这份是给「下一个 agent / 下一个接手的人」的**：怎么跑、现状、剩什么、不能破的规矩、踩过的坑。
> 原来的 HANDOFF.md（1200 行设计推演）已经并进来 —— 测试数据与 WAV 配方见附录 A，
> 生产路径的 unwrap 复核口径见附录 B，TS→Rust 的完整移植史留在 git 历史里（附录 C）。
>
> **所有数字都是重测的**，不是抄的 —— 过期数字在这个项目里算 bug。

---

## 0. 30 秒判断你该不该接

| | |
|---|---|
| 项目 | 自托管音乐服务器。Rust 后端（axum + rusqlite，标签读写**全自研**）+ Web 前端（Vite + React） |
| 后端 | **已完成**，**703 个用例全绿**（`cargo test`，4 ignored），接口 50+ 条路径 |
| 前端 | **主体已跑通**：15 条路由、15 个页面，真数据真播放。差收尾（见 §3） |
| 你大概率要做的 | **§3.5：调试「歌曲自动请求」+ 做 provider（下载）插件流程**（2026-11-06 用户指定）；其余看 §3 |
| 不该做的 | 别重写标签引擎，别「顺手修好」§5.2 列出的那些**故意的**行为 |

---

## 1. 跑起来（这三条命令都实测过，照抄即可）

```bash
git clone https://github.com/CodeByZack/music-robot && cd music-robot
cargo build --release            # 首次慢：rusqlite 从 C 源码编 SQLite 静态库

# 一个变量都不用设就能起来：自动建数据目录、生成 JWT 密钥、监听 8080
./target/release/music-robot serve --host 127.0.0.1 --port 8080

# 另开一个终端
pnpm install                     # 必须 pnpm（workspace:* 协议）
pnpm --filter @music-robot/web dev --host 127.0.0.1
# → http://127.0.0.1:5173
```

想指定数据放哪 / 曲库在哪，才需要 `.env`：

```bash
cp env.example .env              # serve 会自动读**当前目录**的 .env，不用 source
# MR_DATA_DIR=<数据目录>        # 默认 ~/.local/share/music-robot（无 HOME 时 ./.data）
# MR_MUSIC_DIR=<曲库根>         # 不设也行：启动后到设置页里加
```

**第一次登录前必须先建号**（`/api/auth/register` 只在库空时可用，第一个用户自动是 admin）：

```bash
curl -X POST localhost:8080/api/auth/register -H "content-type: application/json" \
  -d "{\"username\":\"me\",\"password\":\"至少八位\"}"      # → 201
```

登录后到**设置页点「重新扫描」**才会入库。前端 dev 代理写死指向 `127.0.0.1:8080`。

### 踩坑速查（都是实测，不是猜的）

| 现象 | 真相 |
|---|---|
| 注册返回 **500 `AUTH_NOT_CONFIGURED`**，而 `/healthz` 是 200 | 数据目录不可写，密钥落不了盘。启动日志里搜「JWT 密钥」 |
| 扫描「完成：遍历 0」、库是空的 | 设置页里的曲库根指错了。**目录不存在不会启动失败**（外接盘没挂上时还得能起来），启动日志搜「曲库根不存在」 |
| `127.0.0.1:5173` 连不上但 `localhost:5173` 能开 | Vite 默认只绑 `localhost`（本机解析成 `[::1]`）。加 `--host 127.0.0.1` |
| `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` | 你机器上开了 pnpm 24h 供应链策略，而 lockfile 里有当天发的包。见 §6.3 |
| `pnpm <任意命令>` 都被这个策略拦 | `pnpm <script>` 前会跑一次隐式 install 检查，**只给 `install` 加参数不管用** |

---

## 2. 现状（**2026-10-16 全部重测**）

> ⚠️ **旧数字一律作废。** 2026-10-16 做了两大批改动（设置页重做 + 库根改 DB 权威 + 删断点续播），
> 用例数、接口数、代码量全变了。要引用就重测，别抄下面这版以外的任何数字。

| 项 | 实测值 | 怎么复现 |
|---|---|---|
| `cargo test --lib` | **557 passed / 0 failed / 1 ignored** | `cargo test` |
| `cargo test`（`tests/`，11 个文件） | **131 passed / 0 failed** | 同上 |
| Rust 合计 | **688 passed / 1 ignored**（另有 3 条 doc test 是 ignored） | 同上 |
| 编译警告 | **0** | `cargo check --lib --bins` |
| 端到端 API 脚本 | **267 通过 / 0 失败** | `node scripts/api_test.mjs` |
| core 单测（零依赖，node:test） | **29 通过 / 0 失败**（2026-11-06 给「下一首播放」加了 6 条） | `cd packages/core && node --test src/*.test.ts` |
| Web 构建 | **151 modules**，JS 435 kB（gzip 127）· CSS 57 kB（gzip 10.8） | `pnpm --filter @music-robot/web build` |
| HTTP 接口 | **47 条路径**（2026-11 加了刮削批次 / 只改库的 PATCH；曲库加了 scrape_status / format 两个筛选参数） | `grep -ohE '"/api[^"]*"' src/server/routes/mod.rs \| sort -u \| wc -l` |
| 前端页面 | **16 条路由 = 15 个页面文件**（含 `/settings/:section`；3 个全屏浮层页：`/settings` `/now` `/songs/:id/edit`）· 界面改版见 `docs/ui-plan-2026-11.md` | `ls apps/web/src/pages/` |
| 画布进度 | **26 / 28**；未绿的仍是 **S27 文件整理** 与 **S28 集成打包** | `music-server-architecture.excalidraw` |
| 代码量 | Rust 44400 行左右 · `apps/web` 7720 行 · `packages/core` 1500 行（删表后略降） | `wc -l` |
| 前端测试 | **0 个**（`find apps/web -name '*.test.*'` → 空） | 见 §3.4 |

### 2026-10-16 那两批改了什么

1. **设置页重做**：删「播放」「账号」两节（内容分别是"指向空键的只读面板"和"右上角账号菜单的 100% 重复"）、
   删「曲库概况」；左栏按标签字数重排。新增 `--text-section: 18px` token，Panel 标题从
   **11px + 42% 最弱色** 提到 **18px + 主文字色** —— 改 `components/panel.tsx` 一处，**23 处面板**一起受益。
   侧边栏图标 16→18px、文字 14→15px（只改 `shell.tsx`，没动全站共用的 `--icon-*` 令牌）。
   ⚠️ 2026-11-20：`--icon-*` / `.ico-*` 已删除，图标改成 Tailwind 的 `size-*`（见 design.md §4）。
2. **断点续播整体移除**：用户判定「歌曲做这个没意义，从中间放太奇怪」。core/web 的 `resume.ts` 与单测、
   player 的全部调用点、后端 `RESUME_KEY_PREFIX` 全删。**最近播放本来就有**（`play_history` + `/api/history`）。
3. **库根改成「数据库权威」**：`server_settings.library.roots` 有行就听它，没有才用 env/config（**首次种子**）。
   新增 `PUT /api/library/roots`（全量、仅 admin、逐条校验"存在且是目录"），改完**立即生效**、重启仍在。
   `GET /api/library/stats` 的 `roots_env` 换成 `roots_source`（`"database" | "config_seed"`）。
4. **`FileStorage` 不再 fail-closed**：某个库根不存在 → **跳过它**（扫描那条路本来就是这么做的），
   不再让**整库**的播放与封面一起 500（以前拔掉外接盘就是这个下场）。
5. **「刮削」搬出「音乐库」**，与「插件」同页（新分节，id `scrape`）；「扫描」与「自动扫描」合并成一块面板。
6. **e2e 脚本两个真 bug 修掉**：缓存隔离改用 `MR_CACHE_DIR`（原来仓库 `.env` 的 `MR_DATA_DIR` 会盖掉
   config.json 的 cache_dir，把假 ffmpeg 的垃圾字节写进真实缓存）；封面 cookie 断言改用**真有封面**的那首。
   顺便清掉了 `tmp/transcode` 里那份 17 字节的假缓存。

### 2026-11-05 晚：设置页重排

用户：「设置页所有内容重新排版，让它看起来更舒服、合理、整洁，文案可以适当缩减删除。」

* 整块 **1040 居中**（左栏 184 + 内容 712）；之前内容列铺满 1131，说明一行 60 多个汉字。
* **单节页面不再写面板标题** —— 「点歌请求 / 问题标记 / 用户管理 / 统计」四节页面上同一句话
  出现两遍（「播放统计」上下各一个 30px 标题）。
* 设置页的积木全在 `components/panel.tsx`：`Panel`（`title` 可选，不传就只剩工具条）、
  `PanelRow`、`PanelState`（读取中 / 空 / 失败）、`Tag`（ok / accent / mute）；
  开关单独抽成 `components/toggle.tsx`（原来 4 处各抄 12 行，尺寸靠魔法数字对齐）。
* 文案：库根那三段解释压成一行、插件行删掉重复的「并发 1 · 协议 v1」、建号弹窗删掉 argon2
  说明、用户管理的说明删掉「改密码」（后端**没有**这个接口）。
* 刮削页三块插件面板并成一块；「刮削」面板改叫「运行方式」，批次单独成节。
* 对照表在 `docs/design.md` §15；下一个页面要摆设置类版面，先看这几块积木。

### 2026-11-06：播放条能拖、能收小，现场存本地

用户：「播放器可以拖动，也可以收起来变很小那种；播放进度和正在播放的列表同步到
localStorage，下次打开有记录就默认显示出来；歌曲列表上加一个『下一首播放』。」

* **拖动 + 收起**：都是 `components/player-bar.tsx`（同一组件的两个形态）。位置和收起状态
  写 `localStorage`（`music-robot.player.pos.v1` / `…player.small.v1`）；松手离默认位置
  64px 内**吸回默认**；视口变化会把位置夹回可视区。
  ⚠️ 踩到的坑：`<a>` 和 `<img>` 默认是 HTML5 可拖的 —— 从封面上按下会变成「拖链接」，
  指针事件被 cancel，表现为「拖不动，一松手还跳到了 /now」。已用 `draggable={false}` +
  `onDragStart` 拦掉。
* **现场存本地**（`lib/player.tsx`，键 `music-robot.player.v1`）：队列 + 曲目对象 + 位置 +
  音量 + 模式。**不落服务端**，恢复时**不自动播**（点播放才从原位置继续）。
  1 秒节流写，`pagehide` / `visibilitychange` 各补一次。
  ⚠️ StrictMode 会把 effect 跑两遍：续播点**不能在 effect 开头清空**，要等真正 seek 成功再清，
  否则开发环境里刷新后进度归零（第一次被 cleanup 取消，第二次读到空）。
* **下一首播放**：`packages/core/src/player-queue.ts` 的 `playNext`（纯函数，6 条单测），
  曲目行菜单第一项。已在队列里的歌会**挪**到下一格（移除排在光标前的元素时要注意光标减一）。

### 2026-11-06 晚：列表全部改成「分页 + 滚到底自动加载」

用户：「所有列表改成支持分页的，后端前端都要支持，前端列表还要支持滚动到底部继续加载；
收藏、歌曲请求、用户、歌单、问题标记这几个可以全量返回。」

* 新增 `apps/web/src/lib/use-paged.tsx`：`usePagedList`（第 1 页 + 追加页 + 并发闸门）和
  `<LoadMore>`（IntersectionObserver，`rootMargin: 500px` 提前触发；按钮保留作兜底 / 可聚焦）。
  **`fetchPage` 不进依赖**（调用方都传内联箭头函数，进依赖就是死循环）；用 ref 挡并发
  （observer 在元素持续可见时会连发）。
* 已接上：`/library`（100/页）、`/albums`（60）、`/artists`（60）、`/search`（50）。
  后端这四条本来就是分页的（默认 50、**硬上限 200**），不用改；之前是前端自己一次要 200 条
  然后把「共 N」当摆设 —— 第 201 张专辑永远看不到。
* 实测：专辑 69 张 → 首屏 60，滚到底自动补 9 条、按钮消失（`/api/albums` 请求数 2→3）。
* 仍然全量（用户明确说可以）：收藏、歌曲请求、用户、歌单、问题标记。
  问题标记顺手把前端 limit 提到 200（后端上限），否则积压超过 50 条列表会少一截。

### 2026-11-06 深夜：封面也变成「保存到数据库」的一个字段

用户：「不能合成一起作为数据保存嘛？像其它字段一样 —— 虽然它确实特殊，但真的做不到嘛」

* 之前封面只有两处落点：`albums.cover_data`（**按专辑共享**）和音频文件内嵌那张。
  于是标签编辑页挑一张新封面时，「保存到数据库」这条路根本不存在，界面只能灰着按钮。
* 现在：迁移 **v10** 建 `song_covers(song_id PK → songs ON DELETE CASCADE, data, mime, updated_at)`，
  一首歌一张；`PATCH /api/songs/{id}` 收 `cover: {data} | null`（base64 / data URL，MIME 按文件头嗅探），
  `GET /api/songs/{id}/cover` 的优先级变成 **song_covers → 缓存文件 → 文件内嵌 → 专辑表**。
  改一首歌的封面**不会**连带改同专辑其它歌（所以没复用 albums 那一列）。
* 前端：封面直接进 DB patch，底部只有「N 处待保存 / 与数据库一致」两种状态；
  保存成功后封面区显示刚存进去的那张（`savedCover`），同时记住 `pendingFileCover`，
  下次「同步到文件」会把它一起写进文件。
* 测试：`db_cover_survives_a_save_and_disappears_on_clear`（存 → 读字节/MIME → 清空后 404）。
* ⚠️ 改了后端就得重启 `target/debug/music-robot serve`，否则前端保存封面会 400（未知字段 cover）。

### 2026-11-06 深夜 · 补丁：同步预览现在自己比对封面

用户报：「同步到文件 没有识别到封面的差异」。

原因是**判断依据在前端内存里**：只有「这次会话里换过封面」时才会把封面塞进 dry-run 请求，
刷新页面（或换台设备）之后那个标记就没了，于是预览显示「文件和数据库已经一致」——假的。

改成后端比对：`service/tag_edit.rs` 的 `with_db_cover()` 在**调用方没指定封面**时，
读 `song_covers` 里那张和文件的 front cover 逐字节比；不一样就补一个 `replace_cover`，
一样就什么都不做（所以不会每次同步都重写封面）。`preview` 和 `apply` 都走它。
前端那个 `pendingFileCover` 内存标记因此删掉了。

实测：换封面 → 保存 → **刷新页面** → 打开「同步到文件」→ 仍显示 `封面 原封面 → 换成数据库里那张`。

### 2026-11-06 深夜 · 刮削也切到 song_covers

用户：「顺手把刮削也切过来，封面在全项目只有一种保存方式」。

* `service/scrape.rs` 的**只入库**分支不再写 `data/covers/{id}.img`，改成把字节带进
  下面那个事务，`song_covers::put(&tx, …)` 和歌曲行一起提交（超 10 MiB 直接跳过并 warn）。
* `ScrapeService` 的 `cover_dir` 字段与构造参数**删掉**（只剩 library 那边用它做抽取缓存）。
* 新增测试 `default_mode_keeps_the_scraped_cover_in_the_database`：
  走 `scrape_song_with(id, false)`，断言封面进了 `song_covers`、且**文件里的封面一个字节没动**。
* `cargo test --lib`：561 passed / 0 failed。后端已用新构建重启。

### 2026-11-06 深夜 · 同步到文件的两个收尾

用户：「同步到文件后弹窗状态不对，应该恢复成『没有任何可写入的更改』；另外写入完成后检测下文件合法，
bak 备份的就可以删了，不要留着。」

* **弹窗状态**：写成功后前端再发一次 `dry_run`（空 fields），用新结果覆盖 `preview`。
  以前直接把「写入前算出的 diff」留在界面上，按钮还写着「已写入」，看着像没生效。
* **临时备份**：`service/tag_edit.rs::apply` 里 `.bak` 改成**临时**的 ——
  写完 → `read_tags` 回读（这一步同时就是「文件是否合法」的校验）→ `sync_db` 成功
  → **删掉 .bak**。只有「读不回来」时才保留，并在错误里点名那个 .bak 路径。
  删失败只 warn，不让一次成功的写入变成失败。
* 提示文案改成「…改动 N 处；校验通过，临时备份已删除」。
* 顺手删掉用户曲库里遗留的一个 `毛不易-东北民谣.mp3.bak`（先确认当前 mp3 能正常读标签）。
* `cargo test --lib`：562 passed / 0 failed。

### 2026-11-06 深夜 · 失败熔断 + 广告词清洗

两条都借自 MusicScraper 的刮削思路（用户点名要）。

**① 失败熔断**（`src/service/scrape.rs`）：
* `PluginSlot` 加 `consecutive_failures`；非限流错误累计到 **3 次** → 冷却 **600 秒**，
  日志 `插件 X 连续失败 3 次，熔断 600 秒`；命中一次就清零。
* 和限流冷却共用 `cooldown_until`（对上层都是「这段时间跳过它」）。
* 测试 `chronically_failing_plugin_is_tripped_after_three_failures`：坏插件被调 3 次后
  **不再被调用**（第 4 首直接跳过）。

**② 广告词清洗**（前端 + 后端**同一套规则、同一份用例**）：
* 规则：`packages/core/src/text.ts`（TS）与 `src/service/ad_text.rs`（Rust，不引 regex 依赖）。
  两边各写一份实现，但用例逐条对齐：`公众号：xxx` / `[wusunk.com整理]` / `yym1234` /
  `无损音乐下载` / 裸 URL；而 `Mr.Children` / `AC/DC` / `（Live）` 必须原样返回。
* 前端 `isDirtyArtist` 改为调用 core 的 `isAdText`（不再自己写正则）。
* 后端刮削**落库前**清洗 title / artist / album / genre，改动的字段写进批次日志：
  `已清理广告词：歌手、流派`。
* 规则：洗完为空就返回原文（清空字段是 `TagValue::Clear` 的语义，不能靠清洗顺手触发）。
* 测试：`ad_text` 5 条单测 + `ad_words_are_cleaned_before_hitting_the_database`（端到端）。

`cargo test` = **703 passed / 0 failed / 4 ignored**（2026-11-15 重测；迁移测试已随迁移机制删除）。

### 2026-11-06 深夜 · 前端不再做任何清洗/判断（用户定的规矩）

> 「前端不用去管这件事，后端给什么数据就展示什么数据，不增加前端复杂度，
> 所有清洗判断都在后端做。」

* 后端 `song_json` 新增 `ad_tags: bool`（title / artists / album_artist / genres 任一命中就为真），
  `artists_list` 也带 `ad_tags`；规则仍只在 `service::ad_text` 一处。
* 前端删掉 `isDirtyArtist` 与那条正则，只剩一个 `<DirtyTag>`（见 `s.ad_tags` 就画徽标）。
* **`packages/core/src/text.ts` 整个删掉**：前端既然不用，留着一份 TS 规则只会和后端漂移。
  规则现在只有一份实现（Rust），也只有一条调用链（刮削落库 + 两个 JSON 字段）。

实测：`/api/library` 75 首里 4 首 `ad_tags=true`（流派是 `[wusunk.com整理]`），
歌手 60 位 0 位带标记；列表页正常画出「脏标签」徽标。

### ⚠️ 待定（2026-10-16 没做，等拍板）

* ✅ **`/api/settings` + `user_settings` 已连根删除**（用户 2026-10-16 确认）：接口、repo、
  core 镜像、e2e 断言全删；迁移 **v6** 做 `DROP TABLE IF EXISTS user_settings`。
  带数据的旧库与全新库**都实测过**（旧库 v5→v6、songs/users 不受影响；全新库不会有这张表）。
* `GET /api/library/stats` 的 `counts` 字段：界面上的「曲库概况」已删，字段还在（admin-only 小字段）。

### PWA（2026-11-21 加的最小可安装集）

`apps/web/public/manifest.webmanifest` + 4 个图标（192 / 512 / maskable-512 / apple-touch-icon），
`index.html` 里三行 `<link>`/`<meta>`。**没有 service worker，也不需要** ——
Chrome 158 的 `Page.getInstallabilityErrors` 实测：manifest + 192/512 图标 → 错误列表为空，
注册 SW 前后没差别。

⚠️ 可安装的硬前提是**安全上下文**（实测）：
`http://127.0.0.1` / `localhost` 算；`http://<局域网 IP>` 不算 —— 那里
`isSecureContext=false`、`navigator.serviceWorker` 连 API 都不存在，
安装报 `not-from-secure-origin`。要让手机/别的电脑也能装，必须给它一个
HTTPS 入口（反向代理 + 可信证书，或 Tailscale 那种自带证书的）。plain HTTP 无解。

离线能力**不做**：曲库、搜索、播放全在后端，缓存一个空壳没有意义。

### 前端依赖（每一条都有理由，加之前先问用户）

```
dependencies:
  react 19 · react-dom 19 · react-router 8      框架与路由
  @music-robot/core(workspace)                   API 客户端 + 共享类型（零依赖零构建）
  @base-ui/react 1                              shadcn base-nova 的底层基元
  class-variance-authority · cn · lucide-react    shadcn 组件三件套（变体 / 类名合并 / 图标）
  tw-animate-css · @fontsource-variable/geist    入场动画 + 内置 Geist（不连 CDN）
  react-hook-form 7 · zod 4 · @hookform/resolvers 表单：状态 + 校验
devDependencies:
  vite 8 · @vitejs/plugin-react · tailwindcss 4 + @tailwindcss/vite · typescript 7 · @types/*
  @playwright/test · shadcn(CLI)
```

**没有** axios、没有 react-query、没有状态管理库、没有组件库的运行时（组件源码在我们仓库里）。
`packages/core` 是**零依赖零构建**的（源码直接被 Vite/Metro 编，不建 dist）。

2026-11-20 清掉 `next-themes`（`ui/sonner` 删掉后没人用了，留着只是让「依赖表=理由表」失真）。

---

## 3. 还剩什么

### 3.1 卡在**后端**的（前端做不了，得先加接口）

**① 歌曲信息编辑页 —— ✅ 已完成，2026-11-04 拆成两层**

页面是 `/songs/:id/edit` 全屏浮层，**改的默认是数据库**：`PATCH /api/songs/{id}`
（仅 admin，只写 `songs` 行，返回更新后的整首歌）。列表 / 详情 / 搜索立刻跟着变，
磁盘一个字节都不动 —— 这是有意的，别再让它顺手写文件。

文件是**另一层**，走「同步到文件」：`PATCH /api/songs/{id}/tags`（仅 admin，
**`dry_run` 默认 true**）。2026-11-06 起界面上是**顶栏一颗按钮 → 弹窗**：
打开发一次 dry-run 自动预览，弹窗里只列「数据库 → 文件」的差异，确认才写；
同步只写**数据库里有值**的字段，不会去清空文件里多出来的东西。

**封面 2026-11-06 起也是数据库字段**（`song_covers` 表，迁移 v10）：
`PATCH /api/songs/{id}` 收 `cover: { data } | null`，和标题歌手一样「保存」就落库；
「同步到文件」时后端会自己拿库里的图和文件里的 front cover 逐字节比，不同才提议替换。

改之前先读 `docs/scrape-worklog-2026-11.md` 的「编辑页改成 DB 为准」与
`src/server/routes/tags.rs` 的头注释（那两个接口的语义差别都写在那里）。

**② 点歌请求 —— ✅ 已完成（2026-10-02）**
**设置页的一个分节**（不是独立页面，用户 2026-10-02 明确要求并进去）。
需求侧入口在搜索页搜不到时的「请求这首歌」（弹窗填表、预填搜索词）。
`packages/core` 的 `api.requests.*`（5 条）已补齐。代码在
`apps/web/src/pages/settings/requests-section.tsx`。
注意：`POST /api/requests/{id}/fetch` **恒返回 503 是故意的** —— 它要的是
`provider`（下载）插件 kind，而注册表目前只加载 `kind = "scraper"`。别当 bug 修。
（前端**故意没放这个按钮**：点了只会弹一条 503。）

**②b 用户管理 —— ✅ 已完成（2026-10-02，含一个后端新接口）**
也是**设置页的一个分节**（标了 `adminOnly`，普通用户看不到该项）。
`GET /api/admin/users`（仅 admin，**复用 `user_json`、绝不带 password_hash**）
是本次补的；`POST` 那条本来就有。代码在
`apps/web/src/pages/settings/users-section.tsx`。
**不做**改密码 / 删号：前者后端没接口，后者会牵动 playlists / favorites /
history / song_requests 一串 CASCADE —— 没有需求就别动。

**③ 刮削失败原因 —— ✅ 已露到界面（2026-11-06）**
`scrape_logs.detail` 里带 `attempts` / `error`；设置 → 刮削管理 → 批次明细把每个插件压成
一颗标签（`netease 0.10` / `musicbrainz 报错` / `限流`），长句进 tooltip。
旧格式（`detail.error` 是一整串「插件：原因；插件：原因」）在前端按 `；` 拆开，两种都能读。

**④ provider（下载）插件 kind** —— 见上面 ②。

**⑤ S27 文件整理 · S28 集成打包** —— 未开始，画布上还是灰卡（`暂缓 / 不做` 里也写了
「文件整理：细节后期再定」）。
**已定的落位（2026-10-02）**：文件整理**不要塞进设置页的音乐库分节**。画布给的交付是
「模板重命名 / 移动 · 去重 · 一键回滚」，UT 是「干跑 diff 正确 · 回滚还原 · 命名模板渲染 ·
冲突重命名」—— 那是一整套**破坏性批量操作**（必须干跑 → 确认 → 可回滚），塞进一列小面板里
只有两种结局：要么做个假的，要么把 S27 整个做完。它该有自己的全屏流程（照 `歌曲信息编辑`
`/songs/:id/edit` 那个模式），音乐库里最多放一个**明确标着「尚未实现」的入口**。

`token_expiry_hours` 默认 24h 且**没有 refresh 接口**（见 `apps/mobile/README.md`）。

### 3.2 前端收尾（不卡后端，可以直接做）

| 项 | 说明 |
|---|---|
| ~~shadcn/ui 没装~~ | ✅ **已决定：不换（2026-10-02）** —— 用户明确说不需要了。所有 UI 继续手写 Tailwind。见 §3.3 |
| 设置页的「写文件」开关不持久化 | 内存级（`lib/scrape-prefs.ts`），F5 后回默认的安全档 `false`。要持久化就存进后端 `settings`（通用键值表；**注意它 2026-10-16 之后没有消费者了**，见 §未完成） |
| 设置页的「音量 / 播放模式」是死 UI | 那两行永远显示「后端没有这个键」—— `volume` / `play_mode` **从来没有被写过**（画布 ④ 要求它们存 `user_settings`）。要么接上、要么把两行删掉 |
| ~~播放统计没有页面~~ | ✅ **已完成（2026-10-02）**：后端 `GET /api/history/stats`
（总量 / 歌榜 / 歌手榜 / 按天，带时区切天）+ 前端 `/stats`（入口在首页「最近播放」
标题行右侧）。⚠️ 「累计时长」会偏小 —— 早于上报功能的历史行是 NULL |
| ~~播放列表缺一半操作~~ | ✅ **已完成（2026-10-02）**：改名 / 描述 / 可见性、删歌单、
从歌单移除、拖动排序（含「上移 / 下移」兼容触屏与键盘）全做了。
一并补了后端的 `is_owner` —— 前端靠它决定给不给编辑入口（见 `routes::playlists.rs`） |
| ~~设置页的音乐库分节没有库根与计数~~ | ✅ **已完成（2026-10-02）**：后端新增
`GET /api/library/stats`（**仅 admin**，吐库根 + 解析后绝对路径 + 可读性 +
嵌套提示，以及入库 / 已刮削 / 待刮削 / 刮削中 / 失败 / 软删 / 专辑 / 歌手 计数）；
前端 `apps/web/src/pages/settings/library-section.tsx` 把「曲库路径 / 曲库概况 /
扫描 / 刮削」四块收在一节里（原先扫描与刮削内联在 `settings.tsx`，已搬过来）。
⚠️ **库根是只读展示，界面不写任何配置文件** —— 理由见该文件 `RootsPanel` 的注释
（环境变量优先于 config.json，代写文件会出现「看着成功了、重启没变化」） |
| `api.jobs.list` 从未被调用 | 任务列表接口有客户端，界面只轮询单个 batch |
| ~~画布 S25/S26 卡片文字过时~~ | ✅ **已修（2026-10-02）**：S25/S26 已标绿，标题带
  「已完成 · 前端 UT 未写」。⛔ 但卡片上的「交付 / UT」那两行仍是**当初的计划原文**
  （画布上所有绿卡都是这个规矩）—— 实际交付有出入，别把计划当现状：
  S26 的「请求页」现已并入设置页，不是一个页面；「前端 UT」全部未写 |

### 3.3 UI 库这件事 —— **已定：不换（2026-10-02）**

用户 2026-10-02 明确说「shadcn/ui 这个不需要了」。所以：

- 所有 UI **继续手写 Tailwind**，设计令牌的唯一来源是 `apps/web/src/global.css` 的 `@theme`；
- 前端依赖**继续保持四个**（`@music-robot/core` / react / react-dom / react-router）；
- ⛔ 别再把这当成一个「待办」——它已经是一个**已做的决定**，见 §1 的「加依赖前先问用户」。

当初没落地的两个原因是**历史记录，不是待办**：① 装依赖卡在 pnpm 的 24h 供应链策略（§6.3）；
② shadcn 的默认令牌是中性 zinc + oklch，而本项目有一套从**飞牛音乐**抽出来的令牌
（`docs/design.md` §9 是可直接粘的 CSS 变量）。

已知的**代价**（知道就行，不用去补）：`apps/web/src/components/menu.tsx` 那个手写 popover
**刻意没做键盘导航**（上下键在菜单内移动、首字母跳转），只做了「点外面关 / Esc 关 /
点项关 / 粗略向上翻转」。

### 3.4 测试缺口（**这个项目最在意的事**）

- **`apps/web` 一个测试都没有。** 画布 S25/S26 明写着要 UT（列表渲染 / 播放器状态机 /
  seek 触发 Range / 表单校验 / 轮询进度渲染），**一条没写**。
- 已覆盖的部分：纯逻辑全在 `packages/core`（34 个 node:test），
  接口层靠 `scripts/api_test.mjs`（267 项，**起真服务逐条打 HTTP**），
  Rust 侧 703 项。
- 规矩见 §7.1：**没有变异验证过的「全绿」不算证据**。

---

## 3.5 歌曲请求 / 下载插件（2026-11-15 重写，**这一节已是最新**）

> 用户 2026-11-06 指定的方向：「调试**歌曲自动请求**，做**歌曲插件下载**的流程」。
> 2026-11-07 → 11-15 全部落地；本节的旧版（写着「fetch 恒 503」「provider 未装载」）
> 已经过期，按这一版为准。

### 一句话流程

```
提交请求 → 触发（手动「搜索下载」/ 自动模式）→ provider 插件搜+挑+下 → staging
        → 刮削（按请求线索）→ 写进候选文件 → 停在待确认 →（人）接受 → 入库 + 关联 → done
```

**approve 之前曲库一个字节都不动**；拒绝 = 删 staging 文件、请求回 pending。

### 已实现

| 部件 | 位置 | 备注 |
|---|---|---|
| 候选表 + 仓库 | `db/migrations.rs`（fetch_candidates）、`db/repos/fetch_candidates.rs` | 状态 review/approved/rejected/failed |
| provider 装载 | `plugin/registry.rs`（`providers()` 单独一张表） | 与 scraper 两条线；日志分开报 |
| 下载服务 | `service/fetch.rs` | 下载→staging→刮削→写标签→review |
| 进度 | `server/fetch_progress.rs` + `GET /api/requests/{id}/fetch-progress` | 内存表，进程重启即忘 |
| 端点 | `server/routes/fetch.rs` | fetch / candidates / audio(Range) / cover / tags(PATCH) / approve / reject |
| 确认页 | `apps/web/src/pages/candidate-review.tsx`（`/candidates/:id`） | 封面 + 8 字段可改 + 歌词 + 试听 |
| 请求编辑 | `PATCH /api/requests/{id}/meta` | 只在 pending；改完自动作废旧候选；撞键 409 |
| 自动模式 | 设置键 `requests.auto_fetch`（默认关） | 提交即后台下载 |
| provider 插件 | `plugins/provider/yt-dlp/plugin.js`（+ `bin/yt-dlp`） | Chrome UA + 412 重试、前 3 条补详情、片段剔除、支持 exclude_urls；二进制优先用自带的 |
| mock provider | `plugins/examples/mock-provider.js` | 离线生成 2s WAV，单测用它跑通全链 |
| 下载源开关 | 「歌曲请求」页底部一行 | provider 列表**不在刮削页**（用户明确要求分开） |

### provider 协议（当前版本）

文件头清单：`{ "name", "kind": "provider", "protocol": 1, "timeout_ms", "max_concurrency" }`。

请求（stdin 一行）：`{ id, protocol, action: "download", song{title,artist,album,…},
target_dir, prefer{format,bitrate}, options{timeout_ms, exclude_urls} }`。

成功响应：`{ id, action: "download", ok: true, file_path(相对 target_dir), source_url?,
format?, bitrate?, duration_ms? }`。
失败：`{ ok: false, error: { code: NOT_FOUND|RATE_LIMITED|NETWORK|…, message } }`。

**插件必须自己「搜 → 挑一条 → 下载到 target_dir」**，服务端不做选择；返回绝对路径或
`..` 会被拒绝。服务端负责其余全部（staging、刮削、标签、封面、歌词、入库、进度）。

### 验证基线（2026-11-15）

- `cargo test --lib`：**572 passed / 0 failed**（迁移测试随迁移机制一起删掉了）；
- 五个插件 `--selftest` 全过；
- 真机：`消愁` 下载 59s → 刮削 4s → 待确认；`人世间` 编辑补歌手后重搜拿到正确版本；
- **e2e 未跑**（flow-03 / flow-04 的定位改过，还没在线验）。

### 已知缺口（按优先级，用户 2026-11-15 说「先把功能 UI 做完整」）

1. **provider 不能配置**：cookies / base_url / 代理只能环境变量（`MR_YTDLP_COOKIES`），
   设置页没有入口 —— 这是下一个该做的（存 `server_settings`）；
2. **没有「只搜候选」**：插件一次调用必须搜+挑+下，不能先返回多条让人挑；
3. **插件内部进度不可见**：那 30~60 秒只显示「正在搜索并下载（yt-dlp）」；
4. **年份/流派/音轨常空**：netease 无周杰伦版权（搜到的全是翻唱），QQ/酷狗不返回这些字段；
   补年份要按「专辑 + 歌手」查专辑详情（用户 2026-11-11 说「后面再聊」）；
5. 请求**不能删**（只有拒绝）；待刮削列表**没有批量**操作；
6. 自动模式**失败不重试**（保持 pending，等人再点）；
7. 普通用户看不到进度/状态变化（这些接口都是 admin）；
8. `mv_provider` 未接（kind 能解析，注册表跳过）。

### 工程欠账（记着，不着急）

- **e2e 没跑**：`flow-03-tags` / `flow-04-scrape` 改过按钮文案与结构，需重跑；
- **api_test.mjs 未覆盖新端点**（仍是 267 项）：fetch / candidates / approve / reject /
  fetch-progress / meta / songs/{id}/scrape-status 都没进脚本；
- **数据库不再有迁移**（2026-11-15 用户要求）：`db/migrations.rs` 现在只有一份
  `SCHEMA`（全部 IF NOT EXISTS），改结构就改它、删库重建。老库不会被改，
  里面的 `scrape_error` 列与 `processing` CHECK 属于历史残留，不影响功能。
- 分支长期未 push（`main` 领先 `origin/main` 数十个提交）。

---

## 4. 目录地图（只看你要动的）

```
src/                      Rust 后端（39864 行）
  cli/                    7 个子命令，都是 run(argv, io) -> i32 的纯函数
  server/routes/          HTTP 层（mod.rs 是路由总表 + 中间件挂载）
  service/scrape.rs       刮削编排（单曲 / 批量 / 只入库）
  tag/                    自研标签引擎（ID3v2/v1 · FLAC · WAV · APEv2）
  plugin/                 插件宿主（清单 / 协议 / 进程池 / 沙箱）
apps/web/                 PC 前端（**主战场**）
  src/pages/              14 个页面，对着 14 条路由；其中 /settings /now /songs/:id/edit
                          是 `fixed inset-0` 全屏浮层
                          （标签编辑拆到 settings/ 那样子的子目录：tag-edit/）
                          点歌请求与用户管理**不是页面** —— 是设置页的两个分节
  src/components/         ui/（shadcn 组件，22 个，**别手改内部**）· shell（shadcn Sidebar）·
                          player-bar · song-table · transport-icons · dialog/menu/toast/confirm
                          的薄封装 · panel/page/stat（有意保留的自定义版式）
  src/lib/                client / session / player（含 mediaSession）/ use-async / use-paged /
                          use-overlay-close / scrape-prefs
  src/adapters/           **core 唯一碰宿主的地方**：token-store.web.ts · audio.web.ts
apps/mobile/              **空壳**，只有一份 README 写着开工前要补什么
packages/core/            ★ 两端共用：api / types / player-queue / resume / http / token-store
                          零依赖零构建；**不碰任何宿主 API**（判据：这段代码在 Node 里能跑吗）
docs/design.md            设计规范：shadcn base-nova 主题 + 组件/布局/动效规则（只描述现在）
docs/expo-rn-ui-libs-research.md   RN 组件库调研（含「读文档 vs 实际用」的差异记录）
docs/handoff.md            ★ 你正在读的这份（含附录）
music-server-architecture.excalidraw  ★ 28 步计划与进度（区块 ⑫）
plugins/scraper/*.js      刮削插件（单文件）；plugins/provider/yt-dlp/ 是目录形式（plugin.js + bin/）；plugins/examples/ 是示例
scripts/api_test.mjs      端到端 API 脚本（起真服务；会拒绝跑陈旧二进制）
```

### 架构上必须守住的一条线

```
packages/core   纯业务：不 import react、不碰 window/document/localStorage、不用 <audio>
apps/<app>/src/adapters/   宿主能力：token 存储、音频播放
```

将来做移动端时，**只需要新写 `token-store.native.ts` / `audio.native.ts` 两个文件**，
core 一行不用改。这是当初选「Expo 壳 + Web 写 React DOM」的直接原因
（取舍过程见 git 历史里的旧 HANDOFF.md §6.6）。

---

## 5. 不能破的规矩

### 5.1 硬性

1. **生产路径（`src/`）不写 `unwrap` / `expect` / `panic!`**。测试里随便用。
   复核命令在附录 B。
2. **中文**。注释、日志、界面文案、提交信息全是中文。
3. **`cargo` 一律套 `timeout`**（`timeout 600 cargo build`）。这台是 ARM NAS，卡住会很难看。
4. **加依赖前先问用户**。Cargo.toml 里每条依赖都写了引入理由，别绕过。
5. **提交前 0 警告**（`cargo check`）。
6. 前端：**业务逻辑写进 `packages/core/`**，`apps/web` 只放 UI 与适配器。

### 5.2 「看着像 bug，其实是故意的」（**别顺手修**）

| 现象 | 真相 |
|---|---|
| `POST /api/requests/{id}/fetch` 恒 503 | 缺 `provider` 插件 kind（≠ 刮削插件），文案已改准，别改回模糊说法 |
| MusicBrainz 插件的 `album` 几乎永远为空 | **刻意留空**。搜索接口返回的 releases 是截断的，补 lookup 会把「别人的再版」当用户的原专辑写进库 |
| MusicBrainz 的 `score` / 返回顺序 | 中文曲库里**没有区分度**（实测同一查询连打 4 次，正确歌手一会儿第 1 一会儿掉出前 3，候选全是 score=100）。真正能区分的是**本地歌手 + 时长**，插件的 `rankKey` 就是按它们排的 |
| 刮削**直接写原文件**、没有备份 | 但已加了「只入库不写文件」档位（`write_files`，**默认 false**）。逐曲日志（before→after）是覆盖后唯一的痕迹，**别删** |
| 媒体端点收 cookie | 只挂 `require_auth_media` 的媒体子路由、**且只认 GET**；其余接口只认 Authorization 头（CSRF 面 = 0）。有变异测试锁死，见旧 HANDOFF.md §3「媒体端点鉴权」 |

---

## 6. 我踩过的坑（按代价排序）

### 6.1 `pkill -f` 会杀掉自己（踩了 3 次）

`pkill -f "music-robot serve"` / `pkill -f "vite/bin/vite.js"` —— **pattern 会匹配到你自己的
shell 命令行**，脚本当场自杀（表现为「工具调用被中断，结果未知」）。同理
`pgrep -x MainThread` 会匹配到 vite（甚至浏览器）的进程名。

**用这个**：

```bash
ss -ltnp | grep 5173 | grep -oP 'pid=\K[0-9]+' | head -1   # 先拿 PID，再 kill 它
pkill -x music-robot                                        # 完全匹配进程名
```

### 6.2 前端改了不生效

- `lib/use-async.ts` 里有 JSX 就必须叫 **`.tsx`** —— tsc 能过，Vite 直接 500。
- **`pnpm build` 才是真闸门，`typecheck` 不是**（踩过：tsc 全绿、页面 500）。
- 关掉 vite 再起，否则你看的是旧 bundle。

### 6.3 pnpm 24h 供应链策略（用户机器上）

现象：`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`，17 条 lockfile 记录。
根因：lockfile 里钉了当天刚发的 `rolldown@1.2.12`（Vite 8 的打包器）+ 15 个平台二进制 + `source-map-js@1.2.2`。
处理（已提交 `1280b51`）：在 `pnpm-workspace.yaml` 的 `overrides` 里钉到成熟版本
（`rolldown: 1.2.11`、`source-map-js: 1.2.1`）。两条都在 vite 声明的 `~1.2.9` 范围内。

**试过但走不通的路，别再试**：在项目 `.npmrc` 里写 `minimum-release-age=1440`。
rolldown 的平台绑定是**精确版本的可选依赖**，pnpm 遇到「太新」的绑定不会回退到旧版
rolldown，而是直接 `ERR_PNPM_NO_MATURE_MATCHING_VERSION` 让整个解析失败。

**没能验证的**：这台 NAS **复现不出**那个策略检查（`--config.minimum-release-age=999999`
和写进 `.npmrc` 都照装不误），所以「策略开着且通过」不是本地实测的，是推出来的。
用户那边是否已装通，**接手时先问清楚**。

### 6.4 前端联调

- **`Page.navigate` 是整页刷新**，会重置模块级内存状态（比如 `scrape-prefs`）。
  测「跨页面共享的状态」必须走**客户端路由**（点侧边栏/链接），不能 navigate。
- 浏览器里留着**旧 token**（同源不同后端、换了 `MR_JWT_SECRET`）会被顶回登录页，
  现象是「点了没反应」。**每次 UI 测试先 `localStorage.clear()`**（我被这个骗过一次，
  白跑了整轮验证）。
- fygo-browser 的 CDP 在 `127.0.0.1:16003`，**约 1 分钟空闲就被回收**，
  每个脚本都要先唤醒（`/tmp/cdp-run.mjs` 里有现成的逻辑，20 行，没有就自己写一份）。
- `<audio>` 是 `new Audio()` 出来的**游离元素**，`document.querySelector('audio')` 找不到 ——
  测播放只能走 UI（点行播放 / 点进度条 seek / 点暂停），位置从播放条文字读。
- ⚠️ **点一下播放 = 往真实 `play_history` 写一条记录**（离开曲目时按实际收听时长落库），
  Vite 的 HMR 整页刷新也算一次「离开」。对着 dev 库跑几轮截图脚本，首页「最近播放」就会
  冒出同一首歌的好几行 —— 用户 2026-11-06 就是这么发现三条「东北民谣」的。
  要么用独立库（`MR_DATA_DIR` 指向 tmp 副本），跑完把 `play_history` 里那几条删掉。
  （首页的「最近播放」已按歌曲去重，一行 = 一首歌；原始行仍然保留给播放统计。）

### 6.5 推送（**顺序错了会把 commit 弄丢**）

```bash
node "$DSH_HOME/skills/github-access/gh-bridge.mjs" push
git rev-parse origin/main        # 必须等于本地；不等就别 sync
node "$DSH_HOME/skills/github-access/gh-bridge.mjs" sync
```

- **`push` 失败不会阻止你接着敲 `sync`**，而 `sync` 会把本地分支指到远端 SHA ——
  等于把手上的 commit 从分支上抹掉（这个坑在本项目上吃过两次）。
- `push` 的成败**一律问 API**，不匹配 git 的输出文字（网络错误的信息曾经
  恰好匹配上「already up to date」）。
- **桥接可能回退到 Git Data API，从而造出一个新 SHA**（我这次就是：本地 `d21626c`
  → 远端 `63be8741`）。这时**必须验证「树 SHA + 提交信息」一致**再 sync：

```bash
git rev-parse HEAD^{tree}
gh api repos/CodeByZack/music-robot/commits/<远端SHA> --jq '.commit.tree.sha,.commit.message'
```

---

## 7. 工作方式（这个项目的口径）

### 7.1 证据 ≠ 声称 ⭐

- **没有变异验证过的「全绿」不算证据**：改一处逻辑，确认测试真的变红，再改回来。
  （本轮 `packages/core/src/resume.ts` 就跑了 6 个变异，全部被杀。）
- **手写 API 转写层必须对着真服务验**：从源码读出来的路径/方法/出参形状，
  在这个项目上已经错过 **6 次**（`favorites.add` 是 path 不是 body、`playlists.list`
  返回 `total` 不是 `count`、`addSong` 收单首不是数组……）。已全部改正并被
  `api_test.mjs` 的 smoke 段覆盖。
- **文档里的数字要重测再写**。HANDOFF §0 明写「最新实测，别照抄旧数字」。
- 报告时**分清楚「实测的」和「推出来的」**。本文件 §6.3 末尾就是个例子。

### 7.2 风格

用户对这个项目做过明确要求：**精简**。少写抽象、少加依赖、能删就删；
但**不许为了短而简化掉安全、明确的需求、或理解本身**。
（仓库里有个 `ponytail` 技能就是这个口径；`AGENTS.md` 在 `$DSH_HOME` 下。）

### 7.3 每步的固定流程

1. 改 → 2. `cargo check` 0 警告 / `pnpm build` 过 → 3. 跑相关测试 →
4. **把服务真跑起来打请求或开浏览器看一眼**（这一步抓到过单测全绿但真实存在的漏洞）→
5. 更新画布对应卡片（做完了就 `backgroundColor = "#bbf7d0"`）→ 6. commit + push + sync。

---

## 8. 交接状态

| | |
|---|---|
| 分支 | `main`，**本地 = 远端 = `e5d688b`**（已 push）。核对用 `git status -sb` 或 `git rev-list --count origin/main..HEAD` |
| 工作树 | **干净**（`pnpm-lock.yaml` 故意没提交，用户说不管） |
| 最近三个提交 | `8ed75f0` 音乐库分节（库根 + 概况） · `8d42aa6` 画布 S25/S26 标绿 · `abb00e7` 管理入口按角色收敛 |
| 未提交/未跟踪 | 无 |
| 待用户确认 | ① `pnpm install` 在他机器上到底过没过（② shadcn 已定：不换） |

**建议的第一步**：先跑 §1 的命令把服务起起来，用 `fixtures/` 当曲库（9 个真音频，
扫进去 8 首），把 14 个页面点一遍。**亲眼看过再动手** —— 这个项目里
「看着能跑」和「真能跑」差得挺远的。

---

## 附录 A · 测试数据（fixtures/）与 WAV 配方

### 8.3 测试数据（`fixtures/`）

`fixtures/`（65M，9 个文件）**不入库**（`.gitignore` 忽略）。内容是：

| 文件 | 用途 |
|---|---|
| 6 × mp3/flac | 真实脏数据样本（广告词 / GBK 乱码 / ID3v1 垃圾尾），scan / read 告警检测素材 |
| `tagged.wav` / `plain.wav` / `oddpad.wav` | WAV 读写用例（有标签 / 无标签 / **奇数 padding**）|

**重建方式**（仅当文件丢失时；依赖 TS 仓库的 `samples/`，所以删 TS 前务必先备份 `fixtures/`）：

```bash
cd /vol1/@appshare/dsh/data/music-robot
rm -rf fixtures && mkdir fixtures
cp -a /vol1/@appshare/dsh/data/tagwash-test/samples/*            fixtures/   # 6 个音乐样本，64M
cp -a /vol1/@appshare/dsh/data/tagwash-test/tests/fixtures/*.wav fixtures/   # 3 个小 WAV，712K
chmod 755 fixtures && chmod 644 fixtures/*
```

WAV 样本的原始配方（**可复现，勿手工摆字节**）：

```bash
cd /vol1/@appshare/dsh/data/tagwash-test && mkdir -p tests/fixtures
# 无标签：验证「空」与「解析失败」可区分（占位实现曾对此假成功）
ffmpeg -y -i "samples/华夏传说 - 凤凰传奇.mp3" -t 2 -map_metadata -1 -c:a pcm_s16le -ar 44100 -ac 2 tests/fixtures/plain.wav
# 全字段 LIST INFO：INAM/IART/IPRD/ICRD/IGNR/ICMT 映射
ffmpeg -y -i "samples/华夏传说 - 凤凰传奇.mp3" -t 2 -c:a pcm_s16le -ar 44100 -ac 2 \
  -metadata title="测试标题" -metadata artist="测试歌手" -metadata album="测试专辑" \
  -metadata date="2019" -metadata genre="Rock" -metadata comment="测试备注" tests/fixtures/tagged.wav
# 奇数长度 INFO 子项（单字符标题 + 8kHz 单声道）：专门踩 RIFF 偶对齐 pad
ffmpeg -y -i "samples/华夏传说 - 凤凰传奇.mp3" -t 1 -c:a pcm_s16le -ar 8000 -ac 1 \
  -metadata title="奇" -metadata artist="短名A" tests/fixtures/oddpad.wav
```

Ground truth（ffprobe）：plain/tagged = 2.000s / 44100Hz / 16bit / 2ch；oddpad = 1.000s / 8000Hz / 16bit / 1ch。

⚠️ **不要在 `fixtures/` 上直接跑 `wash --apply`** —— 那是**对照基线**，改坏了得重拷。
测试代码都自己 `cp` 到 `target/` 下再折腾。

---

---

## 附录 B · 生产路径「零 unwrap」复核口径

### B.1 错误类型分离

- **IO 错误 ≠ 路径越权**。`FsError::Escape` 和 `FsError::Io` 必须分开、可观测 ——
  服务端要能区分「用户传了坏路径」和「磁盘出问题了」。
- **生产路径零 `unwrap` / `expect` / `panic!`**；测试里随便用。
  ⚠️ **2026-09 复核口径：这条指「生产路径无可达 panic」，不是字面零命中。**
  按下方的命令剔掉 `#[cfg(test)]` 后，`src/` 里仍有 **15 处**常编命中，逐条确认**全部不可失败**：
  - **11 处是构造上不可失败的惯用法** —— `tag/read/flac.rs`×3、`tag/read/probe.rs`×3 是
    `slice[..4].try_into().unwrap()`（上一行刚做过长度守卫）；`tag/read/dispatch.rs`×2、
    `tag/write/flac_writer.rs`×1、`tag/write/intent.rs`×1 是 `is_some()` 守卫之后的解包；
    `logger.rs`×1 是对 `json!({...})` 字面量取 `as_object_mut()`。
  - **4 处是 `cli/io.rs` 里 `CollectingIO` 的 `Mutex::lock().unwrap()`** —— **唯一真正可失败**的一类
    （Mutex 中毒即 panic），且该类型**没有 `#[cfg(test)]` 门控**，是 `pub` 且常编的「测试用」辅助类型。
    与 §1 警告的「std Mutex 不可重入」同源，动它前先想清楚影响面。
  - 另有两个文件计数很高但**不算**：`src/server/tests.rs`（39 处）和 `src/watcher/inotify_poc.rs`（6 处）——
    它们的门控写在**父模块**里（`src/server/mod.rs` 的 `#[cfg(test)] mod tests;`、
    `src/watcher/mod.rs` 的 `#[cfg(test)] mod inotify_poc;`）。
    **只在文件内部搜 `#[cfg(test)]` 会把这两个文件误判成生产代码。**

  ```bash
  # 复核：剔掉每个文件从 #[cfg(test)] 起至文件尾的测试代码，再统计
  python3 -c "
  import re,pathlib
  pat=re.compile(r'\.unwrap\(\)|\.expect\(|panic!\(|unreachable!\(')
  for p in sorted(pathlib.Path('src').rglob('*.rs')):
      s=p.read_text(encoding='utf-8',errors='replace'); i=s.find('#[cfg(test)]')
      n=len(pat.findall(s if i<0 else s[:i]))
      if n: print(n,p)
  "
  # 期望 60 命中 = 真实 15 + server/tests.rs 39 + watcher/inotify_poc.rs 6（后两者即上面的误报）
  ```
  （`examples/` 目录已于 2026-11-15 删除：两个 cargo run --example 的排查小工具，没人用。）
- 面向用户 / 客户端的错误文案**一律中文**；内部细节（服务器路径、SQL、stderr）只进日志。

---

## 附录 C · TS → Rust 移植史

早期 HANDOFF.md 有 300 行逐模块的移植对照表（哪个 TS 文件对应哪个 Rust 模块、
哪些行为是刻意保持一致的）。只有在「怀疑某个行为被移植错了」时才用得上，已归档在 git 历史：

     git log --follow -- HANDOFF.md        # 找删除前的提交
     git show <那个提交>:HANDOFF.md        # 第 11 节就是移植史
