//! 歌曲请求的**自动获取**：触发下载、看候选、试听、接受 / 拒绝。
//!
//! 设计口径（2026-11-07 与用户定稿）：
//! * 一次只下一个候选，下完**停在待确认**（review）；
//! * 候选文件在 staging 里，**曲库一个字节都不动**，直到 approve；
//! * approve = move 进曲库根 → 扫描入库 → 关联请求 → done；
//! * reject = 删文件 + 标 rejected（行留着，便于判断「这个源给的版本被拒过」）。
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::Response;
use serde_json::json;

use crate::db::repos::fetch_candidates::{self, CandidateStatus, FetchCandidate};
use crate::db::repos::{requests, songs};
use crate::server::auth::AdminUser;
use crate::server::error::{ApiError, ApiResult};
use crate::server::state::AppState;
use crate::service::fetch::FetchService;

use super::library::{parse_id, run_db};

/// staging 根目录：与 music.db 同级的 staging/ —— **不在任何曲库根里**，扫描器看不到。
fn staging_root(state: &AppState) -> PathBuf {
    let db = Path::new(&state.config.database.path);
    db.parent()
        .map(|p| p.join("staging"))
        .unwrap_or_else(|| PathBuf::from("staging"))
}

/// 按当前注册表组装一次 FetchService。
///
/// 没存进 AppState 的原因：下载是低频动作（人点一下才跑），而 provider 池的冷却 / 熔断
/// 对「一次请求」没有意义；真要长期复用再升级成槽位。
pub(crate) fn build_service(state: &AppState) -> Result<FetchService, ApiError> {
    let registry = match state.plugins.lock() {
        Ok(guard) => guard.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    };
    Ok(FetchService::new(
        Arc::clone(&state.db),
        registry.providers().to_vec(),
        state.scrape_runner(),
        staging_root(state),
        Duration::from_secs(state.config.scrape.task_timeout_sec.max(1)),
    ))
}

fn candidate_json(c: &FetchCandidate) -> serde_json::Value {
    json!({
        "id": c.id,
        "request_id": c.request_id,
        "provider": c.provider,
        "title": c.title,
        "artist": c.artist,
        "album": c.album,
        "duration_ms": c.duration_ms,
        "bitrate_bps": c.bitrate_bps,
        "format": c.format,
        "file_size": c.file_size,
        "score": c.score,
        "status": c.status.as_str(),
        "error": c.error,
        "created_at": c.created_at,
    })
}

/// POST /api/requests/{id}/fetch —— 触发一次自动获取（后台跑，立刻返回）。
///
/// 同步下载会阻塞十几秒到一分钟（插件 + 网络），所以这里 spawn 一个**独立 OS 线程**：
/// FetchService 内部全是阻塞调用（子进程 / 文件 IO），不能占住 tokio 的 worker。
pub async fn start_fetch(
    _admin: AdminUser,
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let id = parse_id(&raw_id)?;
    // 先确认请求存在：不存在的请求要 404，不能被「没插件」的 503 盖掉。
    exist_request(&state, id).await?;
    let service = build_service(&state)?;
    if !service.has_providers() {
        return Err(ApiError::service_unavailable(
            "未配置下载（provider）插件，无法自动获取",
        ));
    }

    std::thread::spawn(move || {
        match service.fetch(id) {
            Ok(candidate) => crate::serverlog::info(
                "fetch",
                format!(
                    "请求 {id} 下载完成（{}）：候选 {} · {} · {}",
                    candidate.provider,
                    candidate.id,
                    candidate.title.clone().unwrap_or_default(),
                    candidate.artist.clone().unwrap_or_default()
                ),
            ),
            Err(e) => crate::serverlog::warn("fetch", format!("请求 {id} 自动获取失败：{e}")),
        }
    });

    Ok(Json(json!({ "started": true, "request_id": id })))
}

async fn exist_request(state: &AppState, id: i64) -> Result<(), ApiError> {
    let found = run_db(Arc::clone(&state.db), move |conn| Ok(requests::get(conn, id)?.is_some())).await?;
    if found {
        Ok(())
    } else {
        Err(ApiError::not_found("请求的点歌不存在"))
    }
}

/// GET /api/requests/{id}/candidates —— 这条请求的所有候选（新的在前）。
pub async fn list_candidates(
    _admin: AdminUser,
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let id = parse_id(&raw_id)?;
    let items = run_db(Arc::clone(&state.db), move |conn| {
        Ok(fetch_candidates::list_for_request(conn, id)?)
    })
    .await?;
    Ok(Json(json!({
        "items": items.iter().map(candidate_json).collect::<Vec<_>>()
    })))
}

/// GET /api/candidates/{id}/audio —— 试听 staging 里的文件（支持 Range，能拖动进度）。
pub async fn audio(
    _admin: AdminUser,
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
    headers: axum::http::HeaderMap,
) -> ApiResult<Response> {
    let id = parse_id(&raw_id)?;
    let candidate = load(&state, id).await?;
    let path = PathBuf::from(&candidate.file_path);
    let data = tokio::task::spawn_blocking(move || std::fs::read(&path))
        .await
        .map_err(|e| ApiError::internal(format!("读候选文件任务失败：{e}")))?
        .map_err(|e| ApiError::not_found(format!("候选文件读不到：{e}")))?;

    let total = data.len() as u64;
    let mime = mime_of(&candidate);
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| parse_range(v, total));

    let mut response = match range {
        Some((start, end)) => {
            let slice = data[start as usize..=end as usize].to_vec();
            let mut r = Response::new(Body::from(slice));
            *r.status_mut() = StatusCode::PARTIAL_CONTENT;
            r.headers_mut().insert(
                header::CONTENT_RANGE,
                HeaderValue::from_str(&format!("bytes {start}-{end}/{total}"))
                    .map_err(|e| ApiError::internal(e.to_string()))?,
            );
            r
        }
        None => Response::new(Body::from(data)),
    };
    *response.status_mut() = if response.status() == StatusCode::PARTIAL_CONTENT {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };
    let h = response.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_str(&mime).map_err(|e| ApiError::internal(e.to_string()))?);
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(response)
}

fn mime_of(c: &FetchCandidate) -> String {
    match c.format.as_deref() {
        Some("m4a") | Some("mp4") => "audio/mp4".to_string(),
        Some("mp3") => "audio/mpeg".to_string(),
        Some("flac") => "audio/flac".to_string(),
        Some("ogg") | Some("opus") => "audio/ogg".to_string(),
        Some("wav") => "audio/wav".to_string(),
        _ => "application/octet-stream".to_string(),
    }
}

/// 解析 `bytes=start-end`；不合法就返回 None（按整段返回，不影响播放）。
fn parse_range(raw: &str, total: u64) -> Option<(u64, u64)> {
    let rest = raw.strip_prefix("bytes=")?;
    let (a, b) = rest.split_once('-')?;
    let start: u64 = a.trim().parse().ok()?;
    let end: u64 = if b.trim().is_empty() {
        total.saturating_sub(1)
    } else {
        b.trim().parse().ok()?
    };
    if start > end || end >= total {
        return None;
    }
    Some((start, end))
}

/// 等待后台任务落一条候选（前端点完「搜索下载」后轮询这个）。
async fn load(state: &AppState, id: i64) -> ApiResult<FetchCandidate> {
    run_db(Arc::clone(&state.db), move |conn| Ok(fetch_candidates::get(conn, id)?))
        .await?
        .ok_or_else(|| ApiError::not_found("候选不存在"))
}

/// POST /api/candidates/{id}/approve —— 入库。
///
/// 步骤：move 进曲库根 → 扫描（入库）→ 按路径找回 song_id → 关联请求 → done。
/// 这是整条链里**唯一**会动曲库的动作。
pub async fn approve(
    _admin: AdminUser,
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let id = parse_id(&raw_id)?;
    let candidate = load(&state, id).await?;
    if candidate.status != CandidateStatus::Review {
        return Err(ApiError::bad_request("这条候选已经处理过了"));
    }

    let root = state
        .config
        .storage
        .library_roots
        .first()
        .cloned()
        .ok_or_else(|| ApiError::internal("没有配置曲库根，无法入库"))?;
    let src = PathBuf::from(&candidate.file_path);
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("fetch-{id}.audio"));
    // 目标目录：<库根>/requests/（固定一个子目录，不干扰用户已有的目录结构）
    let dest_dir = Path::new(&root).join("requests");
    std::fs::create_dir_all(&dest_dir)
        .map_err(|e| ApiError::internal(format!("建入库目录失败：{e}")))?;
    let mut dest = dest_dir.join(&name);
    if dest.exists() {
        // 同名不覆盖：加 -2 / -3 后缀
        let stem = Path::new(&name)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "fetch".to_string());
        let ext = Path::new(&name)
            .extension()
            .map(|s| format!(".{}", s.to_string_lossy()))
            .unwrap_or_default();
        let mut n = 2;
        loop {
            let candidate_path = dest_dir.join(format!("{stem}-{n}{ext}"));
            if !candidate_path.exists() {
                dest = candidate_path;
                break;
            }
            n += 1;
        }
    }
    tokio::task::spawn_blocking({
        let src = src.clone();
        let dest = dest.clone();
        move || std::fs::rename(&src, &dest)
    })
    .await
    .map_err(|e| ApiError::internal(format!("移动文件任务失败：{e}")))?
    .map_err(|e| ApiError::internal(format!("移动文件失败：{e}")))?;

    // ⚠️ 必须用 **canonicalize 之后**的路径去查歌：扫描入库存的是规范路径，
    //    而 dest 可能是 /tmp/... 这种软链前缀（macOS 的 /tmp → /private/tmp），
    //    直接拿它查会「入库成功但找不回 song_id」（实测踩到）。
    // 文件搬走之后，staging 里这个请求的目录就空了 —— 顺手清掉（删不掉就留着，不影响功能）
    if let Some(dir) = src.parent() {
        let _ = std::fs::remove_dir(dir);
    }

    let dest_str = std::fs::canonicalize(&dest)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| dest.to_string_lossy().into_owned());

    // 扫描入库（LibraryService 是同步阻塞的，搬进 spawn_blocking）
    let library = Arc::clone(&state.library);
    let report = tokio::task::spawn_blocking(move || library.scan())
        .await
        .map_err(|e| ApiError::internal(format!("扫描任务失败：{e}")))?
        .map_err(|e| ApiError::internal(format!("扫描失败：{e}")))?;

    // 按路径找回 song_id（扫描会把新文件入库）
    let path_for_lookup = dest_str.clone();
    let song_id = run_db(Arc::clone(&state.db), move |conn| {
        Ok(songs::find_by_file_path(conn, &path_for_lookup)?.map(|s| s.id))
    })
    .await?;

    let candidate_id = candidate.id;
    let request_id = candidate.request_id;
    let path_for_db = dest_str.clone();
    run_db(Arc::clone(&state.db), move |conn| {
        if let Some(song) = song_id {
            fetch_candidates::set_file_path(conn, candidate_id, &path_for_db)?;
            fetch_candidates::set_status(conn, candidate_id, CandidateStatus::Approved, None)?;
            requests::attach_song(conn, request_id, song)?;
            requests::update_status(conn, request_id, crate::db::models::RequestStatus::Done, None)?;
        } else {
            fetch_candidates::set_status(
                conn,
                candidate_id,
                CandidateStatus::Failed,
                Some("入库后按路径没找回这首歌"),
            )?;
        }
        Ok(())
    })
    .await?;

    if song_id.is_none() {
        let dest_str = dest_str.clone();
        // 文件已经进库目录、扫描也跑了，但按路径没找回来 —— 明确报错，
        // 别让前端弹「已入库」然后列表里没有。
        return Err(ApiError::internal(format!(
            "文件已复制进曲库但扫描后没找到这首歌（{}），请稍后刷新列表确认",
            dest_str
        )));
    }
    Ok(Json(json!({
        "ok": true,
        "song_id": song_id,
        "added": report.added,
        "updated": report.updated,
    })))
}

/// POST /api/candidates/{id}/reject —— 删掉候选文件（请求回到 pending，可再试）。
pub async fn reject(
    _admin: AdminUser,
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let id = parse_id(&raw_id)?;
    let candidate = load(&state, id).await?;
    let path = PathBuf::from(&candidate.file_path);
    let _ = tokio::task::spawn_blocking(move || {
        let _ = std::fs::remove_file(&path);
        if let Some(dir) = path.parent() {
            let _ = std::fs::remove_dir(dir);
        }
    })
    .await;
    run_db(Arc::clone(&state.db), move |conn| {
        fetch_candidates::set_status(conn, id, CandidateStatus::Rejected, Some("人工拒绝"))?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({ "ok": true })))
}

/// 自动获取的总开关（存在 server_settings 里，**默认关**）。
///
/// 用户 2026-11-07 定的：默认关 —— 一开服就把每个请求都扔给 provider，容易把源打爆，
/// 也容易在没人看着的时候下一堆错版本。管理员在「歌曲请求」页里打开。
const AUTO_FETCH_KEY: &str = "requests.auto_fetch";

/// 当前是否开着自动获取。
pub(crate) fn auto_fetch_enabled(state: &AppState) -> bool {
    let db = Arc::clone(&state.db);
    let enabled = match db.acquire() {
        Ok(conn) => crate::db::repos::server_settings::value(&conn, AUTO_FETCH_KEY)
            .ok()
            .flatten()
            .as_deref()
            == Some("1"),
        Err(_) => false,
    };
    enabled
}

/// GET /api/requests/auto-fetch —— 读开关（**仅 admin**）。
pub async fn get_auto_fetch(
    _admin: AdminUser,
    State(state): State<AppState>,
) -> ApiResult<Json<serde_json::Value>> {
    Ok(Json(json!({ "enabled": auto_fetch_enabled(&state) })))
}

/// PUT /api/requests/auto-fetch —— 写开关，请求体 { "enabled": true|false }。
pub async fn put_auto_fetch(
    _admin: AdminUser,
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> ApiResult<Json<serde_json::Value>> {
    let enabled = body
        .get("enabled")
        .and_then(serde_json::Value::as_bool)
        .ok_or_else(|| ApiError::bad_request("enabled 期望 true 或 false"))?;
    let db = Arc::clone(&state.db);
    let value = if enabled { "1" } else { "0" };
    run_db(db, move |conn| {
        Ok(crate::db::repos::server_settings::set(conn, AUTO_FETCH_KEY, value)?)
    })
    .await?;
    Ok(Json(json!({ "enabled": enabled })))
}

/// 在后台跑一次自动获取（提交请求时如果开了自动模式就调它）。
pub(crate) fn spawn_fetch(state: AppState, request_id: i64) {
    let Ok(service) = build_service(&state) else {
        return;
    };
    if !service.has_providers() {
        return;
    }
    std::thread::spawn(move || match service.fetch(request_id) {
        Ok(c) => crate::serverlog::info(
            "fetch",
            format!("请求 {request_id} 自动下载完成：候选 {}", c.id),
        ),
        Err(e) => crate::serverlog::warn("fetch", format!("请求 {request_id} 自动获取失败：{e}")),
    });
}
