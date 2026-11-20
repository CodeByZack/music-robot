//! 刮削插件的管理接口（**全部仅 admin**）。
//!
//! * `GET  /api/plugins`        插件目录 + 已加载清单（含每个插件的开关状态）+ 跳过原因
//! * `PUT  /api/plugins/{file}` 开 / 关单个插件（**立即生效**，不用重启服务）
//! * `POST /api/plugins/reload` 重扫插件目录并重建刮削执行器（往目录里丢了新插件后用）
//!
//! ## 为什么全是 admin
//!
//! 响应里有服务器绝对路径（插件目录、插件文件、跳过原因里的路径）。`song_json` 是
//! **特意**不吐 `file_path` 的，这种信息不该对普通用户开一个口子。
//!
//! ## 为什么都要 spawn_blocking
//!
//! 三条接口都是同步阻塞实现：读目录 / 查库 / 建 worker 池（每个插件一个池 + 一个回收
//! 线程）。它们是**短**阻塞（毫秒到几十毫秒，不遍历曲库），所以按 `crate::server`
//! 的约定走 `spawn_blocking`，而不是 jobs 注册表那套长任务线程。
//!
//! ## 开关的语义
//!
//! 「关掉」= 从刮削尝试序列里摘掉这个插件（不删文件、不改插件）。落库在
//! `server_settings` 的 `plugin.disabled.<文件名>`，所以重启后仍然是关的。
//! **顺序**（2026-11-20 起）：用户在界面上拖动决定，存在 `server_settings` 的
//! `plugin.order`（JSON 数组）。没拖过时用默认顺序（偏好表 + 文件名）。

use axum::extract::{Path, Query, State};
use axum::Json;
use serde_json::{json, Value};

use crate::server::auth::AdminUser;
use crate::server::error::{ApiError, ApiResult};
use crate::server::plugin_admin::PluginEditError;
use crate::server::plugins::{self, PluginAdminError, PluginInventory};
use crate::server::state::AppState;

/// GET /api/plugins —— 插件清单快照。
pub async fn list(State(state): State<AppState>, _admin: AdminUser) -> ApiResult<Json<Value>> {
    let inventory = blocking("读取插件清单", move || plugins::inventory(&state)).await?;
    Ok(Json(inventory_json(&inventory)))
}

/// POST /api/plugins/reload —— 重扫插件目录 + 按开关重建执行器。
///
/// 用途：新丢进来的插件文件不用重启服务就能加载；删掉的文件也不会再被当成可用插件。
/// 返回重载之后的完整清单（前端一次请求就能刷新整页，不必再发一次 GET）。
pub async fn reload(State(state): State<AppState>, _admin: AdminUser) -> ApiResult<Json<Value>> {
    let inventory = blocking("重新加载插件", move || {
        plugins::reload(&state)?;
        plugins::inventory(&state)
    })
    .await?;
    Ok(Json(inventory_json(&inventory)))
}

/// PUT /api/plugins/{file} —— 开 / 关一个插件。请求体 `{ "enabled": true | false }`。
pub async fn set_enabled(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(file): Path<String>,
    body: Option<Json<Value>>,
) -> ApiResult<Json<Value>> {
    let enabled = parse_enabled(body.as_ref().map(|Json(value)| value))?;
    let inventory = blocking("切换插件开关", move || {
        plugins::set_enabled(&state, &file, enabled)
    })
    .await?;
    Ok(Json(inventory_json(&inventory)))
}

/// PUT /api/plugins/order —— 保存界面拖出来的尝试顺序（**整份列表**）。
///
/// 为什么整份而不是「把 a 插到 b 前面」：整份列表能和当前清单对一次账，
/// 少一个文件立刻 400（界面拿的是旧清单），不会写进一份永远对不上的顺序。
pub async fn set_order(
    State(state): State<AppState>,
    _admin: AdminUser,
    body: Json<Value>,
) -> ApiResult<Json<Value>> {
    let files = parse_order(&body)?;
    let inventory = blocking("保存插件顺序", move || plugins::set_order(&state, files)).await?;
    Ok(Json(inventory_json(&inventory)))
}

/// 解析 `{ "files": ["a.js", ...] }`：非空、全是字符串、不重复。
fn parse_order(body: &Value) -> Result<Vec<String>, ApiError> {
    let arr = body
        .get("files")
        .and_then(Value::as_array)
        .ok_or_else(|| ApiError::bad_request("files 必须是字符串数组（按尝试顺序排列的文件名）"))?;
    if arr.is_empty() {
        return Err(ApiError::bad_request("files 不能是空数组"));
    }
    let mut out: Vec<String> = Vec::with_capacity(arr.len());
    for item in arr {
        let file = item
            .as_str()
            .ok_or_else(|| ApiError::bad_request("files 里必须全是字符串"))?;
        if out.iter().any(|seen| seen == file) {
            return Err(ApiError::bad_request(format!("files 里重复了：{file}")));
        }
        out.push(file.to_string());
    }
    Ok(out)
}


// ─────────────────────────────────────────────────────────────────────────────
// 上传 / 删除 / 试跑（2026-11-17）
// ─────────────────────────────────────────────────────────────────────────────

/// 把插件管理面（[`crate::server::plugin_admin`]）的错误翻成 HTTP。
///
/// 映射刻意保持「一件事一个码」：400 = 你给的东西有问题（清单 / 文件名 / 协议），
/// 409 = 同名已存在（要用户确认替换），404 = 文件不在，500 = 磁盘或数据库出事。
fn edit_error(e: PluginEditError) -> ApiError {
    match e {
        PluginEditError::BadRequest(m) => ApiError::bad_request(m),
        PluginEditError::Exists { file } => {
            ApiError::conflict(format!("已存在 {file}；要替换请带 overwrite=true 再提交"))
        }
        PluginEditError::NotFound { file } => ApiError::not_found(format!("插件目录里没有 {file}")),
        PluginEditError::Io(m) => ApiError::internal(m),
    }
}

/// 上传 / 校验用的请求体：`{ content, file?, prefix?, overwrite? }`。
fn parse_upload(body: &Value) -> Result<(String, Option<String>, Option<String>, bool), ApiError> {
    let content = body
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::bad_request("请求体要有 content（插件文件内容）"))?;
    let file = body.get("file").and_then(Value::as_str).map(str::to_string);
    let prefix = body.get("prefix").and_then(Value::as_str).map(str::to_string);
    let overwrite = body.get("overwrite").and_then(Value::as_bool).unwrap_or(false);
    Ok((content.to_string(), file, prefix, overwrite))
}

/// POST /api/plugins/validate —— 只解析，不落盘。
///
/// 界面先用它把「将要装的是什么」摆出来（名称 / 类型 / 协议 / 能力 / 是否同名），
/// 用户确认之后才走安装。这样「传上去才发现装错地方」不会发生。
pub async fn validate(
    State(state): State<AppState>,
    _admin: AdminUser,
    body: Option<Json<Value>>,
) -> ApiResult<Json<Value>> {
    let Some(Json(body)) = body else {
        return Err(ApiError::bad_request("需要一个 JSON 请求体"));
    };
    let (content, file, prefix, _) = parse_upload(&body)?;
    let dir = std::path::PathBuf::from(&state.config.plugins.dir);
    let preview = blocking_edit("校验插件", move || {
        crate::server::plugin_admin::preview_upload(&dir, file.as_deref(), prefix.as_deref(), &content)
    })
    .await?;

    Ok(Json(json!({ "plugin": preview_json(&preview) })))
}

/// 上传预览 → 响应体（单文件上传和目录上传共用同一形状）。
fn preview_json(preview: &crate::server::plugin_admin::PluginPreview) -> Value {
    json!({
        "file": preview.file,
        "dest": preview.dest,
        "name": preview.name,
        "kind": preview.kind,
        "protocol": preview.protocol,
        "capabilities": preview.capabilities,
        "timeout_ms": preview.timeout_ms,
        "max_concurrency": preview.max_concurrency,
        "bytes": preview.bytes,
        "exists": preview.exists,
    })
}

/// POST /api/plugins —— 校验 + 落盘 + 热重载。
pub async fn install(
    State(state): State<AppState>,
    _admin: AdminUser,
    body: Option<Json<Value>>,
) -> ApiResult<Json<Value>> {
    let Some(Json(body)) = body else {
        return Err(ApiError::bad_request("需要一个 JSON 请求体"));
    };
    let (content, file, prefix, overwrite) = parse_upload(&body)?;
    let state_for_install = state.clone();
    let preview = blocking_edit("安装插件", move || {
        crate::server::plugin_admin::install_upload(
            &state_for_install,
            &content,
            file.as_deref(),
            prefix.as_deref(),
            overwrite,
        )
    })
    .await?;

    let inventory = blocking("读取插件清单", move || crate::server::plugins::inventory(&state)).await?;
    Ok(Json(json!({
        "installed": preview.file,
        "plugins": inventory_json(&inventory),
    })))
}

// ─────────────────────────────────────────────────────────────────────────────
// 目录插件上传：草稿（2026-11-20）
//
// 浏览器「选择文件夹」会逐个文件 POST 上来，先落进 <plugins>/.drafts/<id>/，
// 确认后再整体 rename 成 <kind>/<id>/。这样：
//   * 不用解压 zip（不引依赖），大二进制也能传（单文件 64 MiB / 整包 128 MiB）；
//   * 装的时候是原子 rename —— 不会出现"半个插件"被扫描器当成可用插件。
// ─────────────────────────────────────────────────────────────────────────────

/// POST /api/plugins/draft —— 开一个上传会话，返回草稿 id。
pub async fn draft_create(State(state): State<AppState>, _admin: AdminUser) -> ApiResult<Json<Value>> {
    let dir = std::path::PathBuf::from(&state.config.plugins.dir);
    let draft = blocking_edit("新建上传会话", move || {
        crate::server::plugin_admin::create_draft(&dir)
    })
    .await?;
    Ok(Json(json!({ "draft": draft })))
}

/// PUT /api/plugins/draft/{id}/file?path=bin/yt-dlp —— 写一个文件（原始字节）。
pub async fn draft_file(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    body: axum::body::Bytes,
) -> ApiResult<Json<Value>> {
    let rel = query
        .get("path")
        .cloned()
        .ok_or_else(|| ApiError::bad_request("缺少 path 查询参数（相对插件目录的路径）"))?;
    let dir = std::path::PathBuf::from(&state.config.plugins.dir);
    let bytes = body.to_vec();
    let total = blocking_edit("上传插件文件", move || {
        crate::server::plugin_admin::save_draft_file(&dir, &id, &rel, &bytes)
    })
    .await?;
    Ok(Json(json!({ "bytes": total })))
}

/// POST /api/plugins/draft/{id}/preview —— 解析草稿里的入口脚本，返回预览。
pub async fn draft_preview(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let dir = std::path::PathBuf::from(&state.config.plugins.dir);
    let preview = blocking_edit("解析上传目录", move || {
        crate::server::plugin_admin::preview_draft(&dir, &id)
    })
    .await?;
    Ok(Json(json!({ "plugin": preview_json(&preview) })))
}

/// POST /api/plugins/draft/{id}/install —— 把草稿整体装成 <kind>/<id>/。
pub async fn draft_install(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> ApiResult<Json<Value>> {
    let overwrite = body
        .as_ref()
        .and_then(|Json(value)| value.get("overwrite"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let state_for_install = state.clone();
    let (installed, inventory) = blocking_edit("安装插件目录", move || {
        let preview = crate::server::plugin_admin::install_draft(&state_for_install, &id, overwrite)?;
        let inventory = crate::server::plugins::inventory(&state_for_install)
            .map_err(|e| PluginEditError::Io(e.to_string()))?;
        Ok((preview.file, inventory))
    })
    .await?;
    Ok(Json(json!({
        "installed": installed,
        "plugins": inventory_json(&inventory),
    })))
}

/// DELETE /api/plugins/draft/{id} —— 丢掉草稿（取消上传 / 装完清场）。
pub async fn draft_discard(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let dir = std::path::PathBuf::from(&state.config.plugins.dir);
    blocking_edit("丢弃上传会话", move || {
        crate::server::plugin_admin::discard_draft(&dir, &id);
        Ok(())
    })
    .await?;
    Ok(Json(json!({ "ok": true })))
}

/// DELETE /api/plugins/{file} —— 删文件 + 清开关 + 热重载。
pub async fn remove(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(file): Path<String>,
) -> ApiResult<Json<Value>> {
    let state_for_delete = state.clone();
    blocking_edit("删除插件", move || {
        crate::server::plugin_admin::delete_plugin(&state_for_delete, &file)
    })
    .await?;
    let inventory = blocking("读取插件清单", move || crate::server::plugins::inventory(&state)).await?;
    Ok(Json(inventory_json(&inventory)))
}

/// POST /api/plugins/{file}/probe —— 用一条真实的刮削请求试跑一次。
///
/// 只跑这一次：不写库、不动曲库、结果直接回给界面。
pub async fn probe(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(file): Path<String>,
    body: Option<Json<Value>>,
) -> ApiResult<Json<Value>> {
    let Some(Json(body)) = body else {
        return Err(ApiError::bad_request("请求体要有 title"));
    };
    let title = body
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let artist = body.get("artist").and_then(Value::as_str).map(str::to_string);
    let album = body.get("album").and_then(Value::as_str).map(str::to_string);

    let outcome = blocking_edit("试跑插件", move || {
        crate::server::plugin_admin::probe_scraper(
            &state,
            &file,
            &title,
            artist.as_deref(),
            album.as_deref(),
        )
    })
    .await?;

    let candidates: Vec<Value> = outcome
        .candidates
        .iter()
        .map(|c| {
            json!({
                "title": c.title,
                "artist": c.artist,
                "album": c.album,
                "confidence": c.confidence,
                "source": c.source,
            })
        })
        .collect();
    Ok(Json(json!({
        "file": outcome.file,
        "ok": outcome.ok,
        "ms": outcome.ms,
        "candidates": candidates,
        "error": outcome.error,
    })))
}
/// 解析并校验请求体：只接受 `{"enabled": true|false}`。
///
/// 拒绝缺字段、非布尔、null：这三种都更可能是调用方写错了（而不是想「保持原状」），
/// 静默当成某个默认值会让界面显示的和实际生效的不一致。
fn parse_enabled(body: Option<&Value>) -> Result<bool, ApiError> {
    let Some(value) = body else {
        return Err(ApiError::bad_request("请求体必须是 {\"enabled\": true} 或 false"));
    };
    match value.get("enabled").and_then(Value::as_bool) {
        Some(enabled) => Ok(enabled),
        None => Err(ApiError::bad_request(
            "enabled 必须是布尔值：true = 启用，false = 停用",
        )),
    }
}

/// 把同步阻塞的活搬进 blocking 线程池，并把管理面的错误折成 API 错误。
async fn blocking<T, F>(what: &'static str, work: F) -> ApiResult<T>
where
    F: FnOnce() -> Result<T, PluginAdminError> + Send + 'static,
    T: Send + 'static,
{
    let joined = tokio::task::spawn_blocking(work).await;
    match joined {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(e)) => Err(admin_error(e)),
        // 只有阻塞任务 panic 才会走到这里（生产路径没有 panic，但 join 错误必须处理）
        Err(join) => Err(ApiError::internal(format!("{what}任务异常退出：{join}"))),
    }
}

/// 上传 / 删除 / 试跑用的阻塞桥：错误类型是 PluginEditError。
///
/// 和上面那个 blocking 分开写，是为了让两套错误各自映射成自己的 HTTP 码，
/// 而不是把两种错误揉进一个枚举里再到处 match。
async fn blocking_edit<T, F>(what: &'static str, work: F) -> ApiResult<T>
where
    F: FnOnce() -> Result<T, PluginEditError> + Send + 'static,
    T: Send + 'static,
{
    let joined = tokio::task::spawn_blocking(work).await;
    match joined {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(e)) => Err(edit_error(e)),
        Err(join) => Err(ApiError::internal(format!("{what}任务异常退出：{join}"))),
    }
}

/// 管理面错误 → HTTP：找不到这个插件是 404，库里/磁盘出错是 500。
fn admin_error(e: PluginAdminError) -> ApiError {
    match e {
        PluginAdminError::NotFound { file } => {
            ApiError::not_found(format!("插件目录里没有这个插件：{file}"))
        }
        PluginAdminError::BadRequest(m) => ApiError::bad_request(m),
        PluginAdminError::Database(detail) => {
            ApiError::internal(format!("插件管理操作失败：{detail}"))
        }
    }
}

/// 清单 → 响应体（手写 JSON，与项目其余部分一致，不引 serde derive）。
fn inventory_json(inventory: &PluginInventory) -> Value {
    let loaded: Vec<Value> = inventory
        .loaded
        .iter()
        .map(|plugin| {
            json!({
                "file": plugin.file,
                "name": plugin.meta.name,
                // 两条线共用一张清单，前端要靠 kind 分开显示（下载 / 刮削）
                "kind": plugin.meta.kind.as_str(),
                "path": plugin.meta.path.to_string_lossy(),
                "protocol": plugin.meta.protocol,
                "capabilities": plugin.meta.capabilities,
                "timeout_ms": plugin.meta.timeout_ms,
                "max_concurrency": plugin.meta.max_concurrency,
                "enabled": plugin.enabled,
            })
        })
        .collect();
    let skipped: Vec<Value> = inventory
        .skipped
        .iter()
        .map(|(file, reason)| json!({ "file": file, "reason": reason }))
        .collect();
    json!({
        "dir": inventory.dir.to_string_lossy(),
        // 两个子目录的完整路径：界面上每一栏显示自己的落点，不要去前端拼字符串
        "dirs": {
            "scraper": inventory.dir.join(crate::plugin::registry::SCRAPER_DIR).to_string_lossy(),
            "provider": inventory.dir.join(crate::plugin::registry::PROVIDER_DIR).to_string_lossy(),
        },
        "dir_exists": inventory.dir_exists,
        "enabled_count": inventory.enabled_count(),
        "plugins": loaded,
        "skipped": skipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;
    use crate::db::migrations;
    use crate::db::models::Role;
    use crate::db::pool::{DbPool, TempDb};
    use crate::server::auth::sign_token_with_ttl;
    use crate::server::routes::build_router;
    use crate::server::state::AppState;
    use crate::watcher::test_support::TempDir;
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use std::sync::Arc;
    use tower::ServiceExt;

    const SECRET: &str = "s29-secret";

    /// 写一个最小可用的 scraper 插件文件。
    fn write_scraper(dir: &std::path::Path, file: &str, name: &str) {
        let text = format!(
            "// @music-robot\n// {{\"name\":\"{name}\",\"kind\":\"scraper\",\"protocol\":1,\"capabilities\":[\"metadata\"]}}\n// @end\n"
        );
        std::fs::create_dir_all(dir).expect("建插件目录");
        std::fs::write(dir.join(file), text).expect("写插件文件");
    }

    /// 建一个跑完迁移的临时状态，插件目录指向 `dir`。
    fn test_state(tag: &str, dir: &std::path::Path) -> (AppState, TempDb) {
        let (pool, temp) = DbPool::open_temp(tag).expect("建临时文件库池");
        {
            let mut guard = pool.acquire().expect("借连接");
            migrations::apply(&mut guard).expect("应用迁移");
        }
        let mut cfg = Config::defaults();
        cfg.server.jwt_secret = SECRET.to_string();
        cfg.storage.library_roots = vec!["/tmp/s29-music".to_string()];
        cfg.plugins.dir = dir.to_string_lossy().into_owned();
        cfg.scrape.request_delay_ms = 0;
        (AppState::new(Arc::new(pool), Arc::new(cfg)), temp)
    }

    fn issue_token(state: &AppState, username: &str, role: Role) -> String {
        let id = {
            let conn = state.db.acquire().expect("借连接");
            conn.execute(
                "INSERT INTO users (username, password_hash, role, created_at)
                 VALUES (?1, 'hash', ?2, ?3)",
                rusqlite::params![username, role.as_str(), crate::db::now_unix_ms()],
            )
            .expect("预置用户");
            conn.last_insert_rowid()
        };
        let user = crate::db::models::User {
            id,
            username: username.to_string(),
            password_hash: "hash".to_string(),
            role,
            created_at: 0,
            last_login: None,
        };
        sign_token_with_ttl(SECRET, &user, 3600).expect("签发令牌")
    }

    fn request(method: &str, uri: &str, token: Option<&str>, body: Option<&Value>) -> Request<Body> {
        let mut builder = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        match body {
            Some(value) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(value.to_string()))
                .expect("构造请求"),
            None => builder.body(Body::empty()).expect("构造请求"),
        }
    }

    /// 原始字节请求（目录插件上传用）。
    fn request_raw(method: &str, uri: &str, token: Option<&str>, body: Vec<u8>) -> Request<Body> {
        let mut builder = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::CONTENT_TYPE, "application/octet-stream");
        if let Some(token) = token {
            builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        builder.body(Body::from(body)).expect("构造请求")
    }

    async fn call(state: &AppState, req: Request<Body>) -> (StatusCode, Value) {
        let response = build_router(state.clone())
            .oneshot(req)
            .await
            .expect("oneshot");
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .expect("读响应体");
        let body = serde_json::from_slice(&bytes).expect("响应体必须是合法 JSON");
        (status, body)
    }

    /// 状态里当前生效的插件名（按尝试顺序）。
    fn live_plugins(state: &AppState) -> Vec<String> {
        state
            .scrape_runner()
            .service()
            .plugin_names()
            .iter()
            .map(|name| name.to_string())
            .collect()
    }

    #[tokio::test]
    async fn plugin_list_is_admin_only_and_reports_switch_state() {
        let dir = TempDir::new("s29-list");
        write_scraper(dir.path(), "10-a.js", "a");
        write_scraper(dir.path(), "20-b.js", "b");
        std::fs::write(dir.path().join("broken.js"), "没有清单").expect("写坏插件");
        let (state, _temp) = test_state("s29-list", dir.path());
        let admin = issue_token(&state, "admin", Role::Admin);
        let user = issue_token(&state, "user", Role::User);

        // 未登录 401、普通用户 403、admin 200
        let (status, _) = call(&state, request("GET", "/api/plugins", None, None)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        let (status, _) = call(&state, request("GET", "/api/plugins", Some(&user), None)).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "非 admin 不该看到服务器路径");

        let (status, body) = call(&state, request("GET", "/api/plugins", Some(&admin), None)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["dir_exists"], true);
        assert_eq!(body["enabled_count"], 2);
        assert!(
            body["dirs"]["scraper"].as_str().is_some_and(|s| s.ends_with("scraper")),
            "清单要给出 scraper/ 的完整路径：{body}"
        );
        assert!(
            body["dirs"]["provider"].as_str().is_some_and(|s| s.ends_with("provider")),
            "清单要给出 provider/ 的完整路径：{body}"
        );
        let files: Vec<&str> = body["plugins"]
            .as_array()
            .expect("plugins")
            .iter()
            .map(|p| p["file"].as_str().expect("file"))
            .collect();
        assert_eq!(files, vec!["10-a.js", "20-b.js"], "按文件名升序 = 尝试顺序");
        assert_eq!(body["plugins"][0]["name"], "a");
        assert_eq!(body["plugins"][0]["enabled"], true);
        assert_eq!(body["plugins"][0]["capabilities"][0], "metadata");
        assert!(body["plugins"][0]["timeout_ms"].is_number());
        assert_eq!(body["skipped"][0]["file"], "broken.js");
        assert!(
            body["skipped"][0]["reason"]
                .as_str()
                .is_some_and(|r| r.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))),
            "跳过原因必须是中文：{}",
            body["skipped"][0]["reason"]
        );
    }

    #[tokio::test]
    async fn toggling_a_plugin_persists_and_takes_effect_immediately() {
        let dir = TempDir::new("s29-toggle");
        write_scraper(dir.path(), "10-a.js", "a");
        write_scraper(dir.path(), "20-b.js", "b");
        let (state, temp) = test_state("s29-toggle", dir.path());
        let admin = issue_token(&state, "admin", Role::Admin);
        assert_eq!(live_plugins(&state), vec!["a", "b"]);

        // 关掉 b：响应里就是新版清单，且**当前生效的插件表立刻少了一个**（不用重启）
        let (status, body) = call(
            &state,
            request(
                "PUT",
                "/api/plugins/20-b.js",
                Some(&admin),
                Some(&json!({"enabled": false})),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["enabled_count"], 1);
        assert_eq!(body["plugins"][1]["enabled"], false);
        assert_eq!(live_plugins(&state), vec!["a"], "关掉的插件必须立刻退出刮削");

        // 落库了：同一个库上重建一份状态，b 仍然是关的
        let db_path = temp.path().to_path_buf();
        let reopened = {
            let pool = DbPool::new(&db_path).expect("重开库");
            let mut cfg = Config::defaults();
            cfg.server.jwt_secret = SECRET.to_string();
            cfg.storage.library_roots = vec!["/tmp/s29-music".to_string()];
            cfg.plugins.dir = dir.path().to_string_lossy().into_owned();
            AppState::new(Arc::new(pool), Arc::new(cfg))
        };
        assert_eq!(live_plugins(&reopened), vec!["a"], "重启后开关仍要生效");

        // 再打开：回到两个
        let (status, body) = call(
            &state,
            request(
                "PUT",
                "/api/plugins/20-b.js",
                Some(&admin),
                Some(&json!({"enabled": true})),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["enabled_count"], 2);
        assert_eq!(live_plugins(&state), vec!["a", "b"]);
    }

    #[tokio::test]
    async fn toggle_rejects_unknown_plugin_and_malformed_body() {
        let dir = TempDir::new("s29-bad-toggle");
        write_scraper(dir.path(), "10-a.js", "a");
        let (state, _temp) = test_state("s29-bad-toggle", dir.path());
        let admin = issue_token(&state, "admin", Role::Admin);

        let (status, body) = call(
            &state,
            request(
                "PUT",
                "/api/plugins/99-不存在.js",
                Some(&admin),
                Some(&json!({"enabled": false})),
            ),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{body}");

        // 缺字段 / 非布尔都当写错了，不猜默认值
        for bad in [json!({}), json!({"enabled": "true"})] {
            let (status, _) = call(
                &state,
                request("PUT", "/api/plugins/10-a.js", Some(&admin), Some(&bad)),
            )
            .await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        }
        // 坏请求不该改到任何东西
        assert_eq!(live_plugins(&state), vec!["a"]);
    }

    #[tokio::test]
    async fn reload_picks_up_added_files_and_forgets_deleted_ones() {
        let dir = TempDir::new("s29-reload");
        write_scraper(dir.path(), "10-a.js", "a");
        let (state, _temp) = test_state("s29-reload", dir.path());
        let admin = issue_token(&state, "admin", Role::Admin);
        assert_eq!(live_plugins(&state), vec!["a"]);

        // 直接往目录里丢一个新插件（服务正在跑，不重启）
        write_scraper(dir.path(), "20-b.js", "b");
        let (status, body) = call(
            &state,
            request("POST", "/api/plugins/reload", Some(&admin), None),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(live_plugins(&state), vec!["a", "b"], "重载后新插件可用");

        // 删掉一个文件再重载：它必须从清单与执行器里一起消失
        std::fs::remove_file(dir.path().join("10-a.js")).expect("删插件文件");
        let (status, body) = call(
            &state,
            request("POST", "/api/plugins/reload", Some(&admin), None),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(live_plugins(&state), vec!["b"]);
        assert_eq!(body["plugins"][0]["file"], "20-b.js");
    }

    #[tokio::test]
    async fn reordering_persists_and_changes_attempt_order() {
        let dir = TempDir::new("s29-order");
        write_scraper(dir.path(), "10-a.js", "a");
        write_scraper(dir.path(), "20-b.js", "b");
        let (state, _temp) = test_state("s29-order", dir.path());
        let admin = issue_token(&state, "admin", Role::Admin);
        assert_eq!(live_plugins(&state), vec!["a", "b"]);

        let body = json!({ "files": ["20-b.js", "10-a.js"] });
        let (status, resp) = call(
            &state,
            request("PUT", "/api/plugins/order", Some(&admin), Some(&body)),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{resp}");
        assert_eq!(live_plugins(&state), vec!["b", "a"], "执行器必须按新顺序");
        let files: Vec<&str> = resp["plugins"]
            .as_array()
            .expect("plugins")
            .iter()
            .map(|p| p["file"].as_str().expect("file"))
            .collect();
        assert_eq!(files, vec!["20-b.js", "10-a.js"], "返回的清单也是新顺序");

        // 落库：再重载一次，顺序不能回退到默认
        let (status, _) = call(&state, request("POST", "/api/plugins/reload", Some(&admin), None)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(live_plugins(&state), vec!["b", "a"], "顺序要持久化");

        // 重复 / 非字符串 / 没字段 / 空数组 / 不存在的文件 → 400，且不改顺序
        for bad in [
            json!({ "files": ["10-a.js", "10-a.js"] }),
            json!({ "files": [1] }),
            json!({}),
            json!({ "files": [] }),
            json!({ "files": ["ghost.js"] }),
        ] {
            let (status, _) = call(
                &state,
                request("PUT", "/api/plugins/order", Some(&admin), Some(&bad)),
            )
            .await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
        }
        assert_eq!(live_plugins(&state), vec!["b", "a"], "坏请求不该改顺序");
    }

    #[test]
    fn parse_enabled_accepts_only_booleans() {
        assert!(!parse_enabled(Some(&json!({"enabled": false}))).expect("false 合法"));
        assert!(parse_enabled(Some(&json!({"enabled": true}))).expect("true 合法"));

        // 缺字段 / 非布尔 / null / 没 body 都是 400，不猜默认值
        for bad in [json!({}), json!({"enabled": "true"}), json!({"enabled": null})] {
            let err = parse_enabled(Some(&bad)).expect_err("应拒绝");
            assert_eq!(err.status(), axum::http::StatusCode::BAD_REQUEST, "{bad}");
        }
        assert!(parse_enabled(None).is_err(), "没 body 应拒绝");
    }

    #[test]
    fn inventory_json_carries_switch_state_and_skip_reasons() {
        let inventory = PluginInventory {
            dir: std::path::PathBuf::from("/srv/plugins"),
            dir_exists: true,
            loaded: vec![plugins::LoadedPlugin {
                file: "10-a.js".to_string(),
                meta: crate::plugin::PluginMeta {
                    name: "a".to_string(),
                    kind: crate::plugin::PluginKind::Scraper,
                    protocol: 1,
                    capabilities: vec!["metadata".to_string()],
                    command: vec!["node".to_string()],
                    timeout_ms: 15000,
                    max_concurrency: 1,
                    path: std::path::PathBuf::from("/srv/plugins/10-a.js"),
                },
                enabled: false,
            }],
            skipped: vec![("20-bad.js".to_string(), "清单缺失".to_string())],
        };
        let value = inventory_json(&inventory);
        assert_eq!(value["dir"], "/srv/plugins");
        assert_eq!(value["dir_exists"], true);
        assert_eq!(value["enabled_count"], 0, "唯一的插件被关掉了");
        assert_eq!(value["plugins"][0]["file"], "10-a.js");
        assert_eq!(value["plugins"][0]["enabled"], false);
        assert_eq!(value["plugins"][0]["capabilities"][0], "metadata");
        assert_eq!(value["skipped"][0]["file"], "20-bad.js");
        assert_eq!(value["skipped"][0]["reason"], "清单缺失");
    }

    // ── 上传 / 删除 / 试跑（2026-11-17）───────────────────────────────

    fn scraper_text(name: &str) -> String {
        format!(
            "// @music-robot\n// {{\"name\":\"{name}\",\"kind\":\"scraper\",\"protocol\":1,\"capabilities\":[\"metadata\"]}}\n// @end\n"
        )
    }

    #[tokio::test]
    async fn validate_reports_manifest_and_rejects_bad_ones() {
        let tmp = TempDir::new("plugin-upload-validate");
        let (state, _db) = test_state("plugin-upload-validate", tmp.path());
        let token = issue_token(&state, "upload-admin", Role::Admin);

        let body = json!({ "content": scraper_text("demo"), "prefix": "10-" });
        let (st, resp) = call(
            &state,
            request("POST", "/api/plugins/validate", Some(&token), Some(&body)),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{resp}");
        // 单文件插件：身份就是文件名，落在 scraper/ 下
        assert_eq!(resp["plugin"]["file"], "10-demo.js");
        assert_eq!(resp["plugin"]["dest"], "scraper/10-demo.js");
        assert_eq!(resp["plugin"]["kind"], "scraper");
        assert_eq!(resp["plugin"]["protocol"], 1);
        assert_eq!(resp["plugin"]["exists"], false);

        // 没有清单
        let body = json!({ "content": "console.log(1)" });
        let (st, _) = call(
            &state,
            request("POST", "/api/plugins/validate", Some(&token), Some(&body)),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        // 协议版本不对
        let bad = "// @music-robot\n// {\"name\":\"x\",\"kind\":\"scraper\",\"protocol\":9}\n// @end\n";
        let body = json!({ "content": bad });
        let (st, _) = call(
            &state,
            request("POST", "/api/plugins/validate", Some(&token), Some(&body)),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn install_writes_file_reloads_and_refuses_silent_overwrite() {
        let tmp = TempDir::new("plugin-upload-install");
        let (state, _db) = test_state("plugin-upload-install", tmp.path());
        let token = issue_token(&state, "upload-admin", Role::Admin);

        let body = json!({ "content": scraper_text("installed") });
        let (st, resp) = call(&state, request("POST", "/api/plugins", Some(&token), Some(&body))).await;
        assert_eq!(st, StatusCode::OK, "{resp}");
        assert_eq!(resp["installed"], "installed.js");
        // 单文件插件直接落在 scraper/ 下
        assert!(
            tmp.path().join("scraper").join("installed.js").is_file(),
            "文件必须落进 scraper/installed.js"
        );
        let files: Vec<&str> = resp["plugins"]["plugins"]
            .as_array()
            .map(|a| a.iter().filter_map(|p| p["file"].as_str()).collect())
            .unwrap_or_default();
        assert!(files.contains(&"installed.js"), "重载后清单里要有它：{files:?}");

        // 同名再来一次：409
        let body = json!({ "content": scraper_text("installed") });
        let (st, _) = call(&state, request("POST", "/api/plugins", Some(&token), Some(&body))).await;
        assert_eq!(st, StatusCode::CONFLICT);

        // 显式 overwrite：成功
        let body = json!({ "content": scraper_text("installed"), "overwrite": true });
        let (st, _) = call(&state, request("POST", "/api/plugins", Some(&token), Some(&body))).await;
        assert_eq!(st, StatusCode::OK);

        // 下载源插件按 kind 落到 provider/，预览里也能看到落点
        let provider =
            "#!/usr/bin/env node\n// @music-robot\n// {\"name\":\"dl\",\"kind\":\"provider\",\"protocol\":1}\n// @end\n";
        let body = json!({ "content": provider });
        let (st, resp) = call(
            &state,
            request("POST", "/api/plugins/validate", Some(&token), Some(&body)),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{resp}");
        assert_eq!(resp["plugin"]["dest"], "provider/dl.js");

        let (st, resp) = call(&state, request("POST", "/api/plugins", Some(&token), Some(&body))).await;
        assert_eq!(st, StatusCode::OK, "{resp}");
        assert!(
            tmp.path().join("provider").join("dl.js").is_file(),
            "下载源插件必须落进 provider/dl.js"
        );
    }

    #[tokio::test]
    async fn delete_removes_file_and_is_admin_only() {
        let tmp = TempDir::new("plugin-upload-delete");
        let (state, _db) = test_state("plugin-upload-delete", tmp.path());
        let token = issue_token(&state, "upload-admin", Role::Admin);
        // 文件放在子目录里，删除也要能找到（与上传落点一致）
        let scraper_dir = tmp.path().join("scraper");
        std::fs::create_dir_all(&scraper_dir).expect("建 scraper 目录");
        write_scraper(&scraper_dir, "gone.js", "gone");

        let (st, _) = call(
            &state,
            request("DELETE", "/api/plugins/gone.js", None, None),
        )
        .await;
        assert_eq!(st, StatusCode::UNAUTHORIZED);

        let (st, resp) = call(
            &state,
            request("DELETE", "/api/plugins/gone.js", Some(&token), None),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{resp}");
        assert!(!scraper_dir.join("gone.js").exists(), "文件应被删掉");

        let (st, _) = call(
            &state,
            request("DELETE", "/api/plugins/gone.js", Some(&token), None),
        )
        .await;
        assert_eq!(st, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn directory_upload_goes_through_draft_and_installs() {
        let tmp = TempDir::new("plugin-dir-upload");
        let (state, _db) = test_state("plugin-dir-upload", tmp.path());
        let token = issue_token(&state, "dir-admin", Role::Admin);

        let (st, body) = call(
            &state,
            request("POST", "/api/plugins/draft", Some(&token), Some(&json!({}))),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{body}");
        let draft = body["draft"].as_str().expect("draft").to_string();

        let entry = b"#!/usr/bin/env node\n// @music-robot\n// {\"name\":\"dir-dl\",\"kind\":\"provider\",\"protocol\":1}\n// @end\n";
        let (st, body) = call(
            &state,
            request_raw(
                "PUT",
                &format!("/api/plugins/draft/{draft}/file?path=plugin.js"),
                Some(&token),
                entry.to_vec(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{body}");
        let (st, body) = call(
            &state,
            request_raw(
                "PUT",
                &format!("/api/plugins/draft/{draft}/file?path=bin/tool"),
                Some(&token),
                b"#!/bin/sh\n".to_vec(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{body}");

        // 路径穿越必须被挡
        let (st, _) = call(
            &state,
            request_raw(
                "PUT",
                &format!("/api/plugins/draft/{draft}/file?path=../evil.js"),
                Some(&token),
                b"x".to_vec(),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST);

        let (st, body) = call(
            &state,
            request(
                "POST",
                &format!("/api/plugins/draft/{draft}/preview"),
                Some(&token),
                Some(&json!({})),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{body}");
        assert_eq!(body["plugin"]["dest"], "provider/dir-dl/plugin.js");

        let (st, body) = call(
            &state,
            request(
                "POST",
                &format!("/api/plugins/draft/{draft}/install"),
                Some(&token),
                Some(&json!({})),
            ),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{body}");
        assert!(tmp.path().join("provider").join("dir-dl").join("plugin.js").is_file());
        assert!(tmp.path().join("provider").join("dir-dl").join("bin").join("tool").is_file());
        // 草稿已经 rename 走了，不该留空目录
        assert!(!tmp.path().join(".drafts").join(&draft).exists());
    }

    #[tokio::test]
    async fn delete_removes_a_directory_style_plugin_entirely() {
        let tmp = TempDir::new("plugin-upload-del-dir");
        let (state, _db) = test_state("plugin-upload-del-dir", tmp.path());
        let token = issue_token(&state, "upload-admin", Role::Admin);
        let plugin_dir = tmp.path().join("provider").join("dl");
        std::fs::create_dir_all(plugin_dir.join("bin")).expect("建插件目录");
        std::fs::write(
            plugin_dir.join("plugin.js"),
            "#!/usr/bin/env node\n// @music-robot\n// {\"name\":\"dl\",\"kind\":\"provider\",\"protocol\":1}\n// @end\n",
        )
        .expect("写入口脚本");
        std::fs::write(plugin_dir.join("bin").join("tool"), "#!/bin/sh\n").expect("写附属文件");

        let (st, _) = call(
            &state,
            request("DELETE", "/api/plugins/dl", Some(&token), None),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        assert!(!plugin_dir.exists(), "目录形式的插件要连整个目录一起删掉");
    }

    #[tokio::test]
    async fn probe_runs_the_plugin_once_and_reports_candidates() {
        let tmp = TempDir::new("plugin-probe");
        let (state, _db) = test_state("plugin-probe", tmp.path());
        let token = issue_token(&state, "upload-admin", Role::Admin);

        // 用 sh 写一个最小的刮削插件：读一行请求，回一行响应（不依赖 node）。
        let script = concat!(
            "#!/bin/sh\n",
            "read -r line\n",
            "echo '{\"id\":\"p\",\"protocol\":1,\"action\":\"scrape\",\"ok\":true,\"candidates\":[",
            "{\"confidence\":0.93,\"tags\":{\"title\":\"T\",\"artist\":\"A\"}}]}'\n",
        );
        let manifest = concat!(
            "#!/bin/sh\n",
            "// @music-robot\n",
            "// {\"name\":\"probe\",\"kind\":\"scraper\",\"protocol\":1}\n",
            "// @end\n",
        );
        // 写进新的 scraper/ 子目录：试跑必须能按 kind 目录找到文件（locate 覆盖）
        let scraper_dir = tmp.path().join("scraper");
        std::fs::create_dir_all(&scraper_dir).expect("建 scraper 目录");
        std::fs::write(
            scraper_dir.join("probe.sh"),
            format!("{manifest}{script}"),
        )
        .expect("写测试插件（带清单）");

        let body = json!({ "title": "如愿", "artist": "王菲" });
        let (st, resp) = call(
            &state,
            request("POST", "/api/plugins/probe.sh/probe", Some(&token), Some(&body)),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{resp}");
        assert_eq!(resp["ok"], true, "{resp}");
        assert_eq!(resp["candidates"][0]["title"], "T");
        assert_eq!(resp["candidates"][0]["artist"], "A");
    }

}
