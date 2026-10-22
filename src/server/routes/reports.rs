//! 歌曲问题标记 API：用户点一下、留一句话；管理员看列表、改完点完成。
//!
//! * POST  /api/songs/{id}/reports   建一条标记（登录即可）
//! * GET   /api/songs/{id}/reports   这首歌上「我标过没有」+ 未处理条数（登录即可）
//! * GET   /api/reports?status=open  管理员的列表（**仅 admin**）
//! * PATCH /api/reports/{id}         标成已处理（**仅 admin**，open → done）
//!
//! 它只是一个**提醒**：没有分类、没有期望值、没有处理人。管理员自己把歌改好，
//! 回来点「完成」—— 所以这里**不会**顺手去改歌曲的任何字段。

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use serde_json::{json, Value};

use crate::db::models::{ReportStatus, SongReport};
use crate::db::repos::{reports, songs, users};
use crate::server::auth::{AdminUser, AuthUser};
use crate::server::error::{ApiError, ApiResult};
use crate::server::state::AppState;

use super::library::{parse_id, run_db};

/// 备注上限。一句话而已，128 字符够用；挡的是「把整篇乐评贴进来」。
const MAX_NOTE_CHARS: usize = 128;

fn report_json(r: &SongReport) -> Value {
    json!({
        "id": r.id,
        "song_id": r.song_id,
        "user_id": r.user_id,
        "note": r.note,
        "status": r.status.as_str(),
        "created_at": r.created_at,
        "updated_at": r.updated_at,
    })
}

/// 取备注：缺省 / null / 空白都算「没写」，不报错。
fn parse_note(body: &Value) -> Result<Option<String>, ApiError> {
    let Some(value) = body.get("note") else { return Ok(None) };
    if value.is_null() { return Ok(None); }
    let text = value
        .as_str()
        .ok_or_else(|| ApiError::bad_request("note 必须是字符串或 null"))?
        .trim()
        .to_string();
    if text.is_empty() { return Ok(None); }
    let chars = text.chars().count();
    if chars > MAX_NOTE_CHARS {
        return Err(ApiError::bad_request(format!(
            "备注不能超过 {MAX_NOTE_CHARS} 个字符（当前 {chars} 个）"
        )));
    }
    Ok(Some(text))
}

/// POST /api/songs/{id}/reports —— 标记这首歌有问题。
///
/// 成功 **201** + `{ report }`。歌不存在 / 已下架 → 404。
pub async fn create(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(raw_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let song_id = parse_id(&raw_id)?;
    let note = parse_note(&body)?;
    let user_id = auth.0.id;
    // 先确认歌还在：不然会留下指向不存在歌曲的孤儿行（外键会拦，但报错是 500）。
    run_db(Arc::clone(&state.db), move |conn| {
        if songs::get(conn, song_id, false)?.is_none() {
            return Err(ApiError::not_found("请求的歌曲不存在"));
        }
        Ok(())
    })
    .await?;

    let report = run_db(Arc::clone(&state.db), move |conn| {
        let id = reports::insert(conn, song_id, user_id, note.as_deref())?;
        let r = reports::get(conn, id)?.ok_or_else(|| ApiError::internal("刚插入的标记读不回来"))?;
        Ok(report_json(&r))
    })
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "report": report }))))
}

/// GET /api/songs/{id}/reports —— 我在这首歌上标过没有 + 未处理条数。
///
/// 只给两个布尔/计数：界面要的就是「按钮变成已标记」和「这首歌被报了几次」。
pub async fn on_song(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(raw_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let song_id = parse_id(&raw_id)?;
    let user_id = auth.0.id;
    let (reported, count) = run_db(Arc::clone(&state.db), move |conn| {
        let mine = reports::open_by_user_on_song(conn, song_id, user_id)?.is_some();
        let count = reports::count_open_by_song(conn, song_id)?;
        Ok((mine, count))
    })
    .await?;
    Ok(Json(json!({ "reported": reported, "open_count": count })))
}

/// GET /api/reports?status=open&limit=50&offset=0 —— 管理员的列表。
///
/// 每行带上歌曲标题/歌手与报告人用户名：列表页不该再为每一行打一次请求。
pub async fn list(
    _admin: AdminUser,
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let status = match params.get("status").map(|s| s.trim()) {
        None | Some("") => None,
        Some("open") => Some(ReportStatus::Open),
        Some("done") => Some(ReportStatus::Done),
        Some(other) => {
            return Err(ApiError::bad_request(format!(
                "status 只能是 open 或 done（收到 {other}）"
            )))
        }
    };
    let limit = params
        .get("limit")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(50)
        .clamp(1, 200);
    let offset = params
        .get("offset")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(0)
        .max(0);

    let rows = run_db(Arc::clone(&state.db), move |conn| {
        let list = reports::list(conn, status, limit, offset)?;
        let mut out = Vec::with_capacity(list.len());
        for r in &list {
            let song = songs::get(conn, r.song_id, false).ok().flatten();
            let who = users::get(conn, r.user_id).ok().flatten();
            out.push(json!({
                "report": report_json(r),
                "song": song.map(|s| json!({
                    "id": s.id,
                    "title": s.title,
                    "artists": s.artists,
                })),
                "user": who.map(|u| json!({
                    "id": u.id,
                    "username": u.username,
                })),
            }));
        }
        Ok(json!({ "items": out }))
    })
    .await?;
    Ok(Json(rows))
}

/// PATCH /api/reports/{id} —— 标成已处理。
///
/// **幂等**：已经 done 的再点一次也是 200（前端重复点不报错）。
pub async fn mark_done(
    _admin: AdminUser,
    State(state): State<AppState>,
    Path(raw_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&raw_id)?;
    let report = run_db(Arc::clone(&state.db), move |conn| {
        let changed = reports::mark_done(conn, id)?;
        let r = reports::get(conn, id)?;
        match (changed, r) {
            (_, None) => Err(ApiError::not_found("请求的标记不存在")),
            (_, Some(r)) => Ok(report_json(&r)),
        }
    })
    .await?;
    Ok(Json(json!({ "report": report })))
}
