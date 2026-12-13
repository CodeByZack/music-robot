//! 路由组装与处理器。
//!
//! S14 只搭骨架：健康检查 + 统一 404 / 405 + CORS。
//! S15 在这里接线认证：公开的注册 / 登录，以及挂鉴权中间件的 /api/auth/me 与
//! /api/admin/ping 占位。
//! S16 在这里挂曲库 API（library / songs / albums / artists / search），
//! 按画布要求全部进**受保护**子 Router。
//! S17 在这里挂扫描 / 刮削 API（触发 + 轮询 + 任务列表），同样进受保护子 Router，
//! 且全部要求 admin。
//! S18 在这里挂流式播放（GET /api/stream/:id，支持 Range），同样进受保护子 Router。
//! S20 在这里挂封面（GET /api/songs/:id/cover），同样进受保护子 Router；它的数据来源
//! 是「先读专辑表、空了回退到文件内嵌封面」，为什么必须有回退见 crate::audio::cover。
//! S22 在这里挂播放列表（/api/playlists 的 8 条 CRUD + 权限 + 排序），同样进受保护子
//! Router；「看不见的歌单 → 404、看得见但不是属主 → 403」的口径见 routes::playlists 头注释。
//! S21 在这里挂播放周边（/api/history、/api/favorites 共 5 条），同样进受保护子 Router；
//! 按登录用户隔离、收藏幂等见 routes::playback 头注释。
//! S23 在这里挂歌曲请求（/api/requests 的提交 / 列表 / 状态机 / fetch / link），同样进
//! 受保护子 Router；去重键归一化、合并投票、权限口径与状态机见 routes::requests 头注释。
//! 管理端其余路由属于 S19–S23 中尚未落地的部分，不要提前塞进来。

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{header, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use axum::{middleware, Json, Router};
use serde_json::json;
use tower_http::cors::{AllowOrigin, CorsLayer};

use super::error::ApiError;
use super::state::AppState;

/// S15 认证路由（注册 / 登录 / 当前用户 + admin 占位接口）。
pub mod auth;

/// S16 曲库路由（library / songs / albums / artists / search）。
///
/// 全部挂在下面的受保护子 Router 上：画布明确「所有 API 先过 JWT 鉴权」，
/// 未携带有效令牌一律 401。
pub mod library;

/// S17 扫描 / 刮削路由（触发 + 轮询 + 任务列表）。
///
/// 这五个接口**全部要求 admin**：扫描 / 刮削是重操作，普通用户不该触发。
/// 未登录 → 受保护子 Router 的 require_auth 中间件给 401；非 admin → AdminUser
/// 提取器给 403。
pub mod jobs;

/// S18 流式播放路由（GET /api/stream/{id}，支持 HTTP Range）。
///
/// 挂在受保护子 Router 上：画布要求播放接口要登录（handler 里再用 AuthUser 兜底）。
pub mod stream;

/// S20 封面路由（GET /api/songs/{id}/cover）。
///
/// 挂在受保护子 Router 上：封面与其它业务接口一致，要求登录（handler 里再用 AuthUser 兜底）。
pub mod cover;

/// S22 播放列表路由（CRUD + 权限 + 排序）。
///
/// 8 条路由全部挂在受保护子 Router 上：未登录一律 401。权限口径（**别统一成 403**）：
/// 看不见的歌单（不存在 / 别人的私有）一律 404，看得见但不是属主（别人的公开歌单）
/// 才是 403。完整理由见本模块头注释。
pub mod playlists;

/// S21 播放周边路由（history / favorites / settings）。
///
/// 7 条路由全部挂在受保护子 Router 上：未登录一律 401。三组数据**按登录用户隔离**
/// （user_id 只来自 AuthUser，绝不从请求体取），收藏幂等与 settings 的滥用上限
/// 见本模块头注释。断点续播的键约定（resume:{song_id} = 毫秒字符串）也写在那边。
pub mod playback;

/// S23 歌曲请求（点歌）路由（提交 / 列表 / 状态机 / fetch / link）。
///
/// 全部挂在受保护子 Router 上：未登录一律 401。权限口径：普通用户**只看得到自己
/// 提交的**（?status= 与全量列表 → 403），PATCH / fetch / link 三条写接口仅 admin。
/// 去重键归一化（大小写 / 空白 / 全半角）、合并投票幂等与状态机见 routes::requests
/// 模块头注释 —— 归一化是本步骤的核心，规则与理由都写在那里。
pub mod reports;
pub mod fetch;
pub mod requests;

/// 刮削插件管理（/api/plugins 的 3 条）。
///
/// 三条全部要求 admin：响应里有插件目录与插件文件的**服务器绝对路径**
/// （`song_json` 特意不吐 `file_path`，这里不该另开一个口子）。
/// 开关落库、立即重建执行器，口径见 routes::plugins 模块头注释。
pub mod plugins;

/// S26 手工编辑标签（/api/songs/{id}/tags）。
///
/// GET 读当前**文件**标签（登录即可）；PATCH 预览 / 写入标签，**仅 admin** ——
/// 它会直接覆盖原文件且不可撤销（`atomic_replace` 无备份），与扫描 / 刮削同一量级。
/// 请求体的 `dry_run` **默认为 true**，所以「预览」是默认行为，「写盘」要显式要求。
/// 字段语义（不传 = 保持 / null = 清空 / 传值 = 设置）见 routes::tags 模块头注释。
pub mod tags;

/// 组装好的路由别名（state 已经塞进去，服务与测试都直接用）。
pub type AppRouter = Router;

/// 组装 Router。
///
/// 特意**不绑定端口**：测试可以直接对返回的 Router 用 tower::ServiceExt::oneshot
/// 发请求，不必真的监听 socket；只有 crate::server::run 才做 bind + serve。
pub fn build_router(state: AppState) -> AppRouter {
    // 需要「已登录」的路由单独拼一个子 Router，把鉴权中间件只挂在这一组上。
    // 若直接对整个 Router 用 route_layer，连 /healthz、/api/auth/login 都会被要求登录。
    //
    // 中间件的职责：取 Bearer 令牌 → 验签 → 按 sub 查库（鉴权以数据库为准）→
    // 把 AuthUser 放进请求扩展。失败（缺失 / 格式错 / 过期 / 篡改 / alg:none）都是 401，
    // 响应体是 S14 的统一形状 { error: { code, message, details } }。
    let protected = Router::new()
        .route("/api/auth/me", get(auth::me))
        // 滑动续期：有效令牌换新令牌，手机端不用每天重登。
        .route("/api/auth/refresh", post(auth::refresh))
        // S16+ 管理端路由的占位：用来验证「普通用户访问管理路由是 403」这条 UT。
        .route("/api/admin/ping", get(auth::admin_ping))
        // 建号唯一入口：`/api/auth/register` 只在库空时可用（初始化引导），
        // 之后由管理员走这里建用户。只有 admin 能调。
        // GET 是建号那一半的补全 —— 没有它「建完就查不到现在有谁」，
        // 管理界面只剩一张表单。两条都只回 user_json（绝不带 password_hash）。
        .route(
            "/api/admin/users",
            get(auth::admin_list_users).post(auth::admin_create_user),
        )
        // ── S16 曲库 API ──────────────────────────────────────────────────
        // 画布：所有 API 先过 JWT。这 6 条一律放在受保护子 Router 里，由下面的
        // require_auth 中间件统一拦截；handler 里还各自提取 AuthUser 兜底，
        // 免得将来有人把路由挪去公开组时静默变成匿名可用。
        //
        // 路径参数用 axum 0.8 的花括号写法（旧写法 :id 在 matchit 0.8 下会 panic）。
        .route("/api/library", get(library::library))
        // 曲库概况（库根 + 计数）。**必须与 /api/library 分开注册**：静态段
        // 不能和同级的动态参数混在一个 route 里，而且这条要 AdminUser
        // （它要吐服务器绝对路径），/api/library 是登录即可。
        .route("/api/library/stats", get(library::library_stats))
        // 库根的**运行期**替换（全量，仅 admin）。写库即权威，见 server::library_roots。
        .route("/api/library/roots", put(library::put_roots))
        // GET 读库里的行；PATCH 只改库（应用层的真相）。写文件是另一个动作，走 /tags。
        .route(
            "/api/songs/{id}",
            get(library::song).patch(tags::update_song_meta),
        )
        // S26 标签编辑：GET 读当前**文件**标签（登录即可），PATCH 预览 / 写入标签。
        // PATCH 会**直接覆盖原文件**且不可撤销（atomic_replace 无备份），所以它
        // 在 handler 里用 AdminUser 提取器要求管理员，与 /api/scrape 同档；
        // 且请求体的 `dry_run` **默认为 true**（忘了传不会误写）。
        //
        // 它单独成一个子 Router，只为了**放宽 body 上限**：换封面要把图片 base64 塞进
        // JSON，而 axum 默认上限是 2MB（base64 后只够传 1.5MB 的图）。
        // 放在这条上而不是全局限，其余接口的请求体依然很小。
        // 列表与详情并存：/api/albums 与 /api/albums/{id}、/api/artists 与 /api/artists/{name}
        .route("/api/albums", get(library::albums_list))
        .route("/api/albums/{id}", get(library::album))
        .route("/api/artists", get(library::artists_list))
        .route("/api/artists/{name}", get(library::artists))
        .route("/api/search", get(library::search))
        // ── S17 扫描 / 刮削 API ───────────────────────────────────────────
        // 画布：首次全盘扫描手动触发；刮削队列 = songs.scrape_status='pending'；
        // 进度用轮询（已定，不用 WebSocket）。五个接口**全部 admin 专属** ——
        // 扫描 / 刮削是重操作，普通用户不该触发（handler 里用 AdminUser 提取器兜底）。
        //
        // POST 触发立刻 202 + batch_id，长任务在 jobs 注册表登记的独立线程里跑；
        // 同类任务已在跑时由注册表的原子单例锁拒绝 → 409。
        .route("/api/scan", post(jobs::start_scan))
        .route("/api/scan/{batch_id}", get(jobs::scan_status))
        // 批次汇总（界面上「一批一批」看的那个列表）在前，逐曲明细在后。
        .route("/api/scrape/batches", get(jobs::scrape_batches))
        .route("/api/scrape/logs", get(jobs::scrape_logs))
        .route("/api/scrape", post(jobs::start_scrape))
        .route("/api/scrape/{batch_id}", get(jobs::scrape_status))
        // 标签编辑页的「刮削」按钮：**只查不写**（不落库、不写文件、不动 scrape_status）。
        // 放在受保护路由的末尾（普通内置上限即可 —— 请求体是空的）。
        .route("/api/songs/{id}/scrape", post(tags::query_scrape))
        // 手动改刮削状态（「这首不用刮」/「放回待刮削」）
        .route(
            "/api/songs/{id}/scrape-status",
            patch(jobs::set_scrape_status),
        )
        .route("/api/jobs", get(jobs::list))
        // 定时刷新（自动扫描）：画布上原来那步是「常驻监听」，用户 2026-10-16 改成
        // 「定时刷新或手动刷新就行」—— 手动那半早就有（POST /api/scan），这两条是定时那半。
        // 间隔存在 server_settings 里（不写配置文件），0 = 关闭。
        .route(
            "/api/auto-scan",
            get(jobs::get_auto_scan).put(jobs::put_auto_scan),
        )
        // 插件管理：清单 / 单个开关 / 重载。开关落库后**立即重建**刮削执行器。
        .route("/api/plugins", get(plugins::list).post(plugins::install))
        // 静态段与 /api/plugins/{file} 是兄弟节点：axum 0.8 里静态段优先，不冲突。
        .route("/api/plugins/reload", post(plugins::reload))
        .route("/api/plugins/validate", post(plugins::validate))
        // 拖拽排序：整份顺序一次提交（静态段 "order" 优先于下面的 {file}，axum 0.8 认）。
        .route("/api/plugins/order", put(plugins::set_order))
        // 目录插件上传：草稿 → 逐文件写 → 预览 → 整体安装（2026-11-20）
        .route("/api/plugins/draft", post(plugins::draft_create))
        // 单文件上限 64 MiB：yt-dlp 的二进制约 34 MB，默认 body limit 不够
        .route(
            "/api/plugins/draft/{id}/file",
            put(plugins::draft_file).layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .route("/api/plugins/draft/{id}/preview", post(plugins::draft_preview))
        .route("/api/plugins/draft/{id}/install", post(plugins::draft_install))
        .route("/api/plugins/draft/{id}", delete(plugins::draft_discard))
        .route("/api/plugins/{file}", put(plugins::set_enabled).delete(plugins::remove))
        .route("/api/plugins/{file}/probe", post(plugins::probe))
        // ── S22 播放列表 ──────────────────────────────────────────────────
        // 画布：GET/POST /api/playlists、GET/PUT/DELETE /api/playlists/:id、
        // POST/DELETE/PUT /api/playlists/:id/items[/:song_id]。8 条一律放在受保护
        // 子 Router 里，由下面的 require_auth 中间件统一拦截；handler 里还各自提取
        // AuthUser 兜底，免得将来有人把路由挪去公开组时静默变成匿名可用。
        //
        // 路径参数用 axum 0.8 的花括号写法（旧写法 :id 在 matchit 0.8 下会 panic）。
        // 权限判定（404 还是 403）只在 routes::playlists 的 load_visible / load_owned
        // 两个助手里，**不要**在这里或 handler 里另判一套。
        .route(
            "/api/playlists",
            get(playlists::list).post(playlists::create),
        )
        .route(
            "/api/playlists/{id}",
            get(playlists::detail)
                .put(playlists::update)
                .delete(playlists::delete),
        )
        .route(
            "/api/playlists/{id}/items",
            post(playlists::add_item).put(playlists::reorder_items),
        )
        .route(
            "/api/playlists/{id}/items/{song_id}",
            delete(playlists::remove_item),
        )
        // ── S21 播放周边 API ──────────────────────────────────────────────
        // 画布：POST/GET /api/history、GET/POST/DELETE /api/favorites。
        // 5 条一律放在受保护子 Router 里，由下面的 require_auth 中间件统一拦截；
        // handler 里还各自提取 AuthUser 兜底。
        // 历史 / 收藏**全部按登录用户隔离**：user_id 只来自 AuthUser，
        // 绝不从请求体或查询串读取（那是越权漏洞）。
        //
        // 路径参数用 axum 0.8 的花括号写法（旧写法 :id 在 matchit 0.8 下会 panic）。
        .route(
            "/api/history",
            get(playback::recent_history).post(playback::record_history),
        )
        // 播放统计（画布「历史：最近播放 · 播放统计」的后一半）。
        // **静态路径必须与 /api/history 并列注册**，不要写成 /api/history/{what}——
        // 那会和「按 id 取一条历史」将来的路由抢匹配，也会让 404 文案含糊。
        .route("/api/history/stats", get(playback::history_stats))
        .route("/api/favorites", get(playback::list_favorites))
        .route(
            "/api/favorites/{song_id}",
            post(playback::add_favorite).delete(playback::remove_favorite),
        )
        // ── S30 歌曲问题标记 ──────────────────────────────────────────────
        // 用户看到信息不对就点一下、留一句话；管理员在点歌请求页的「问题标记」
        // 标签页里看。**只是提醒**，不改歌曲任何字段 —— 改歌仍在标签编辑页。
        .route(
            "/api/songs/{id}/reports",
            get(reports::on_song).post(reports::create),
        )
        .route("/api/reports", get(reports::list))
        .route("/api/reports/{id}", patch(reports::mark_done))
        // ── S23 歌曲请求（点歌）API ────────────────────────────────────────
        // 画布：POST /api/requests（提交 + 去重合并）、GET /api/requests（?mine=1 我的 /
        // ?status= 按状态，后者仅 admin）、PATCH /api/requests/:id（状态机，仅 admin）、
        // POST /api/requests/:id/fetch（触发下载，见 routes::fetch）、
        // POST /api/requests/:id/link（关联歌曲并置 done，仅 admin）。
        //
        // 路径参数用 axum 0.8 的花括号写法（旧写法 :id 在 matchit 0.8 下会 panic）。
        // 权限判定集中在 routes::requests 的 list / AdminUser 提取器里，别在这里另判一套。
        .route(
            "/api/requests",
            get(requests::list).post(requests::submit),
        )
        .route("/api/requests/{id}", patch(requests::update))
        // 改请求的歌曲信息（补歌手 / 改歌名），只在 pending 时允许
        .route("/api/requests/{id}/meta", patch(requests::update_meta))
        // 自动获取：触发（后台跑）+ 候选列表 + 试听 + 接受/拒绝。见 routes::fetch。
        .route("/api/requests/{id}/fetch", post(fetch::start_fetch))
        .route("/api/requests/{id}/candidates", get(fetch::list_candidates))
        // 下载进度（内存表，没有记录 = 没在跑）
        .route(
            "/api/requests/{id}/fetch-progress",
            get(fetch::fetch_progress),
        )
        // 批量进度：前端每 1.5 秒只发这一条，不再「每首歌两个请求」
        .route("/api/requests/progress", get(fetch::progress_batch))
        // 自动获取的总开关（默认关）
        .route(
            "/api/requests/auto-fetch",
            get(fetch::get_auto_fetch).put(fetch::put_auto_fetch),
        )
        // 试听走媒体子路由（见下面 media）：<audio src> 带不了 Authorization 头。
        // 入库前的确认页：详情（读文件标签）+ 改字段（只写 staging 文件）
        .route("/api/candidates/{id}", get(fetch::candidate_detail))
        .route("/api/candidates/{id}/tags", patch(fetch::update_candidate_tags))
        .route("/api/candidates/{id}/approve", post(fetch::approve))
        .route("/api/candidates/{id}/reject", post(fetch::reject))
        .route("/api/requests/{id}/link", post(requests::link))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            super::auth::require_auth,
        ));

    // 标签编辑单独成一个子 Router：路径只在这一处注册，另外挂一个更宽的 body 上限。
    // 8MB 的封面 base64 后约 10.7MB，取 12MB 留余量（真正的字节数上限在
    // `tags::MAX_COVER_BYTES` 里检查，这里只是别让 axum 提前把请求拒掉）。
    let tags_router = Router::new()
        .route("/api/songs/{id}/tags", get(tags::get_tags).patch(tags::patch_tags))
        .layer(DefaultBodyLimit::max(TAGS_MAX_BODY))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            super::auth::require_auth,
        ));

    // ── 媒体子路由：鉴权与其余 API 不同 ──────────────────────────────────
    //
    // 这几条的数据要交给 `<audio src>` / `<img src>`，而它们发的是**浏览器自发的
    // 裸 GET，带不了 `Authorization` 头**。所以单独挂 `require_auth_media`：
    // 先试请求头，再试登录时下发的 HttpOnly cookie。
    //
    // ⚠️ 别把这几条挪回 `protected`：那样媒体就只能在 JS fetch 里用，标签全失效。
    let media = Router::new()
        .route("/api/stream/{id}", get(stream::stream))
        // 候选试听：同样要交给 <audio src>，所以走媒体鉴权（cookie 兜底）
        .route("/api/candidates/{id}/audio", get(fetch::audio))
        .route("/api/candidates/{id}/cover", get(fetch::candidate_cover))
        .route("/api/songs/{id}/cover", get(cover::cover))
        // 标签编辑页专用：**只看文件内嵌封面**（上面的 cover 会优先给专辑表那张）。
        .route("/api/songs/{id}/tags/cover", get(tags::file_cover))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            super::auth::require_auth_media,
        ));

    Router::new()
        .route("/healthz", get(healthz))
        // 公开的认证路由：注册 / 登录不要求携带令牌。
        // 公开：登录页要知道「首个管理员是否还没建」，才能决定显不显示注册。
        .route("/api/auth/status", get(auth::status))
        .route("/api/auth/register", post(auth::register))
        .route("/api/auth/login", post(auth::login))
        // 登出也不要求令牌：令牌过期后更需要能登出（cookie 是 HttpOnly，JS 删不掉）
        .route("/api/auth/logout", post(auth::logout))
        .merge(protected)
        .merge(tags_router)
        .merge(media)
        // 未知路径：先当静态资源找（前端产物已经打进二进制），找不到再回统一 404。
        .fallback(serve_static_or_not_found)
        .method_not_allowed_fallback(method_not_allowed)
        .layer(build_cors())
        .with_state(state)
}

/// 标签编辑路由的请求体上限。
///
/// 比 `tags::MAX_COVER_BYTES`（8MB）宽：封面以 base64 进 JSON，膨胀 4/3，
/// 8MB 的图约 10.7MB。真正的字节数上限在 `parse_cover` 里检查并给中文报错，
/// 这里只负责别让 axum 用默认的 2MB 把请求提前拒掉（那样错误信息也没用了）。
const TAGS_MAX_BODY: usize = 12 * 1024 * 1024;

// ─────────────────────────────────────────────────────────────────────────────
// CORS
// ─────────────────────────────────────────────────────────────────────────────

/// 构造 CORS 层。
///
/// 当前策略（开发默认）：只放行本机回环地址（localhost / 127.0.0.1 / [::1]）的
/// 任意端口，其余来源一律不加 Access-Control-Allow-Origin。
///
/// 背景：前后端分离开发时前端跑在 Vite（http://localhost:5173），与 API 不同源，
/// 浏览器会先发预检；生产若用反向代理把页面与 /api 放在同一 origin，则根本不需要 CORS。
///
/// 生产部署收紧方式（S24+ 前端与部署形态确定后再定）：
///   1. 把允许的站点 origin（如 https://music.example.com）做成配置项，这里改成
///      从 state / 配置读取的精确白名单（AllowOrigin::list），或交给反代统一处理；
///   2. 只放行真正用到的方法与请求头，不要图省事全开；
///   3. 只有用 Cookie 会话时才需要 allow_credentials(true)，而那时来源绝不能是通配。
///
/// 这里**不用 CorsLayer::permissive()**：它等于 Access-Control-Allow-Origin: *，
/// 配合将来的鉴权头会把接口暴露给任意站点发起的跨站请求。
fn build_cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(allowed_origin))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
}

/// 来源判定：只认本机回环的 http(s) 源（端口不限）。
fn allowed_origin(origin: &HeaderValue, _parts: &axum::http::request::Parts) -> bool {
    let Ok(text) = origin.to_str() else {
        return false;
    };
    // 依次剥掉 scheme，再按 host 前缀判断，要求 host 后紧跟端口或结束。
    ["http://", "https://"].iter().any(|scheme| {
        text.strip_prefix(scheme).is_some_and(|rest| {
            ["localhost", "127.0.0.1", "[::1]"].iter().any(|host| {
                rest.strip_prefix(host)
                    .is_some_and(|tail| tail.is_empty() || tail.starts_with(':'))
            })
        })
    })
}

// ─────────────────────────────────────────────────────────────────────────────
// handlers
// ─────────────────────────────────────────────────────────────────────────────

/// GET /healthz —— 健康检查。
///
/// 顺带探一次数据库（SELECT 1）：探到故障返回 503，状态码如实体现依赖状态，
/// 而不是永远 200。探活会阻塞，所以包在 spawn_blocking 里。
///
/// 成功时另外带上**插件加载概况**：刮削没工作时，「是没插件、还是插件全坏了」必须能
/// 一眼看到，而不是去翻启动日志（见 AppState::plugins 的注释）。
///
/// ⚠️ 本端点**免鉴权**（见 build_router 的说明），所以只给加载成功的**文件名**与跳过
/// **数量**，**不给跳过的原因** —— 那些原因里拼了服务器绝对路径（建工作目录失败 /
/// 读目录失败都带 path），不该出现在公开端点上。要看原因翻启动 stderr。
async fn healthz(State(state): State<AppState>) -> Response {
    // 先把概况拷出来：下面 state 会被 move 进 spawn_blocking。
    let report = state.plugin_registry().report().clone();
    let loaded = report.loaded.clone();
    let skipped_count = report.skipped_count();

    let probed = tokio::task::spawn_blocking(move || state.probe_db()).await;
    match probed {
        Ok(Ok(())) => (
            StatusCode::OK,
            Json(json!({
                "status": "ok",
                "plugins": { "loaded": loaded, "skipped_count": skipped_count },
            })),
        )
            .into_response(),
        Ok(Err(e)) => e.into_response(),
        // 只有阻塞任务 panic 才会走到这里；生产路径没有 panic，但 join 错误必须处理。
        Err(join) => ApiError::internal(format!("健康检查任务异常退出：{join}")).into_response(),
    }
}

/// 未知路径：先找打进二进制的前端产物，再回统一 404。
///
/// 三档（顺序有语义）：
/// 1. `/api/*` 一律走 JSON 404 —— 接口写错时回一个 HTML 壳子最难排查；
/// 2. 文件命中 → 原样返回（`/assets/*` 带哈希，长缓存）；
/// 3. 其余（前端路由）→ index.html，交给 React Router。
async fn serve_static_or_not_found(uri: Uri) -> Response {
    let path = uri.path();
    if path.starts_with("/api/") {
        return not_found(uri).await.into_response();
    }

    let cache = if path.starts_with("/assets/") {
        // Vite 产物名里带内容哈希：同一个 URL 永远不会变，可以缓存一年
        "public, max-age=31536000, immutable"
    } else {
        "no-store"
    };

    if let Some((bytes, mime)) = crate::server::web::lookup(path) {
        return static_response(bytes, mime, cache);
    }
    if let Some(index) = crate::server::web::index() {
        // 前端路由（/settings/requests、/songs/3/edit）刷新时也要能打开
        return static_response(index, "text/html; charset=utf-8", "no-store");
    }
    not_found(uri).await.into_response()
}

fn static_response(bytes: &'static [u8], mime: &'static str, cache: &'static str) -> Response {
    let mut response = Response::new(Body::from(bytes));
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    response
}

/// 未知接口：统一 404 形状。
async fn not_found(uri: Uri) -> ApiError {
    ApiError::not_found(format!("请求的接口不存在: {}", uri.path()))
}

/// 路径存在但方法不支持：统一 405 形状（axum 默认是空 body）。
async fn method_not_allowed(method: Method, uri: Uri) -> ApiError {
    ApiError::method_not_allowed(format!("不支持用 {method} 请求: {}", uri.path()))
}
