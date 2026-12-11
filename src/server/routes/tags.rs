//! 手工编辑标签路由（S26 · 标签编辑）。
//!
//! ## 为什么 GET 和 PATCH 的权限不一样
//!
//! * **读**标签无害 —— 和 `/api/songs/{id}` 同档，登录即可。
//! * **写**标签会**直接覆盖原文件**（`atomic_replace`：copy → tmp → verify → rename，
//!   没有备份、不可撤销）。这与扫描 / 刮削同一量级，所以 **PATCH 仅 admin**
//!   （`AdminUser` 提取器，与 `/api/scrape` 一致）。前端据此隐藏非管理员的编辑入口。
//!
//! ## dry_run 默认 **true**
//!
//! 请求体不写 `dry_run` 时**只算差异、一个字节都不写**（等价 CLI `write --preview`）。
//! 忘了传参数不会误写文件 —— 安全的那一档是默认值，和 `write_files` 默认 false 同一个口径。
//!
//! ## 字段名
//!
//! 读写都用**复数规范名**（与 `AudioMetadata` 一致）：`artists` / `genres` / `composers`。
//! 为了好记，PATCH 也接受 CLI 的单数别名 `artist` / `genre` / `composer`。
//! 值可以是字符串或字符串数组；**`null` 表示清空该字段**（与「不传 = 保持原样」区分开）。

use axum::extract::{Path, State};
use axum::Json;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde_json::{json, Value};

use crate::server::auth::{AdminUser, AuthUser};
use crate::server::error::{ApiError, ApiResult};
use crate::server::state::AppState;
use crate::service::{CoverOp, TagEditError};
use crate::tag::read::{AudioMetadata, Picture};
use crate::tag::write::intent::{is_unset_key, sniff_image_mime, WritableFields};

use std::sync::Arc;

use super::library::{parse_id, run_db};
use crate::db::repos::{albums, songs};
use crate::db::models::Song;
use crate::db::repos::RepoResult;

/// 封面数据的上限。
///
/// 为什么要设：封面走 base64 传（**不引新依赖** —— `base64` 本来就在，JWT 在用；
/// 也不用开 axum 的 multipart 特性），代价是体积膨胀 1/3。
/// 路由级 body 上限要比它宽（见 `routes/mod.rs` 的 `TAGS_MAX_BODY`）。
pub(crate) const MAX_COVER_BYTES: usize = 8 * 1024 * 1024;

/// 「JSON 字段名 → CLI 风格的 unset 键」对照表。
///
/// 为什么需要两套名字：`WritableFields.unset` 收的是 **CLI 风格**键
/// （`album-artist` / `track-total` …，见 `tag::write::intent::UNSET_KEYS` 与
/// `merge_fields` 的映射），而 HTTP 侧用更自然的蛇形复数名。转换集中在这一张表里，
/// 免得散落在解析代码各处。
const FIELD_TO_UNSET_KEY: &[(&str, &str)] = &[
    ("title", "title"),
    ("artists", "artist"),
    ("album", "album"),
    ("album_artist", "album-artist"),
    ("track", "track"),
    ("track_total", "track-total"),
    ("disc", "disc"),
    ("disc_total", "disc-total"),
    ("year", "year"),
    ("genres", "genre"),
    ("composers", "composer"),
    ("comment", "comment"),
    ("lyrics", "lyrics"),
    ("lyrics_timed", "lyrics-timed"),
];

/// 单数别名 → 规范名（CLI 用单数，Web 用复数，两个都收）。
const ALIASES: &[(&str, &str)] = &[
    ("artist", "artists"),
    ("genre", "genres"),
    ("composer", "composers"),
    ("albumartist", "album_artist"),
    ("tracktotal", "track_total"),
    ("disctotal", "disc_total"),
    ("lyricstimed", "lyrics_timed"),
];

/// 字符串字段（只列真需要单值的；多值字段另走 `str_list`）。
const TEXT_FIELDS: &[&str] = &[
    "title",
    "album",
    "album_artist",
    "year",
    "comment",
    "lyrics",
    "lyrics_timed",
];
/// 多值字段（字符串或字符串数组都收）。
const LIST_FIELDS: &[&str] = &["artists", "genres", "composers"];
/// 数值字段。
const NUM_FIELDS: &[&str] = &["track", "track_total", "disc", "disc_total"];

/// `null` 之外的标量 → 字符串。数字也收（年份写成 `2015` 而不是 `"2015"` 很常见）。
fn as_text(value: &Value, key: &str) -> Result<String, ApiError> {
    match value {
        Value::String(s) => Ok(s.clone()),
        Value::Number(n) => Ok(n.to_string()),
        Value::Bool(_) => Err(ApiError::bad_request(format!("字段 {key} 期望字符串"))),
        _ => Err(ApiError::bad_request(format!("字段 {key} 期望字符串"))),
    }
}

/// 字符串或字符串数组 → `Vec<String>`。数组里的非字符串项直接报错，不做静默丢弃。
fn as_text_list(value: &Value, key: &str) -> Result<Vec<String>, ApiError> {
    match value {
        Value::Array(items) => items
            .iter()
            .map(|item| as_text(item, key))
            .collect::<Result<Vec<_>, _>>(),
        other => Ok(vec![as_text(other, key)?]),
    }
}

fn as_number(value: &Value, key: &str) -> Result<i64, ApiError> {
    value
        .as_i64()
        .ok_or_else(|| ApiError::bad_request(format!("字段 {key} 期望整数")))
}

/// 请求体 → `WritableFields`。
///
/// 三种语义：**不传 = 保持原样**、**传 null = 清空**、**传值 = 设为该值**。
pub(crate) fn parse_fields(body: Option<&Value>) -> Result<(WritableFields, bool, bool), ApiError> {
    let Some(root) = body.and_then(Value::as_object) else {
        return Err(ApiError::bad_request("请求体必须是一个 JSON 对象"));
    };

    // dry_run 默认 **true**（安全那一档）；backup 默认 false。
    let dry_run = match root.get("dry_run") {
        None => true,
        Some(Value::Bool(b)) => *b,
        Some(_) => return Err(ApiError::bad_request("dry_run 期望布尔值")),
    };
    let backup = match root.get("backup") {
        None => false,
        Some(Value::Bool(b)) => *b,
        Some(_) => return Err(ApiError::bad_request("backup 期望布尔值")),
    };

    // 字段放在 `fields` 子对象里（与 dry_run 等控制项分开，避免名字撞车）。
    let raw = root
        .get("fields")
        .and_then(Value::as_object)
        .ok_or_else(|| ApiError::bad_request("缺少 fields 对象（可以给空对象 {}）"))?;

    let mut fields = WritableFields::default();
    let mut unset: Vec<String> = Vec::new();

    for (raw_key, value) in raw {
        // `unset` 是控制项（在字段区里，因为它是「要清空哪些字段」的列表），
        // 单独在循环外处理 —— 不挡在这里的话会被下面的未知字段校验拒掉。
        if raw_key == "unset" {
            continue;
        }
        // 封面自己一套：`null` = 删除、对象 = 替换（+ base64 数据）。
        if raw_key == "cover" {
            parse_cover(value, &mut fields)?;
            continue;
        }
        let key = ALIASES
            .iter()
            .find(|(alias, _)| alias == raw_key)
            .map(|(_, canonical)| *canonical)
            .unwrap_or(raw_key.as_str());

        // 未知字段明确报错，不静默忽略 —— 否则拼错一个字段名会变成「保存成功了但没生效」。
        if !TEXT_FIELDS.contains(&key) && !LIST_FIELDS.contains(&key) && !NUM_FIELDS.contains(&key) {
            return Err(ApiError::bad_request(format!(
                "未知字段：{raw_key}（可用：{}）",
                [TEXT_FIELDS, LIST_FIELDS, NUM_FIELDS].concat().join(", ")
            )));
        }

        if value.is_null() {
            let unset_key = FIELD_TO_UNSET_KEY
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, cli)| *cli)
                .ok_or_else(|| ApiError::bad_request(format!("字段 {key} 不支持清空")))?;
            unset.push(unset_key.to_string());
            continue;
        }

        match key {
            "title" => fields.title = Some(as_text(value, key)?),
            "album" => fields.albums = Some(vec![as_text(value, key)?]),
            "album_artist" => fields.album_artist = Some(as_text(value, key)?),
            "year" => fields.year = Some(as_text(value, key)?),
            "comment" => fields.comment = Some(as_text(value, key)?),
            "lyrics" => fields.lyrics = Some(as_text(value, key)?),
            "lyrics_timed" => {
                let text = as_text(value, key)?;
                // 同步歌词必须是 LRC。没有一行带 [mm:ss] 的东西写进 SYLT 也放不出来。
                // 在**解析阶段**就拒掉而不是留给写入层，是为了让「预览」也能报错 ——
                // 否则用户点了预览一切正常、点写入才炸，白写一份自己的文件。
                if !text.trim().is_empty()
                    && crate::tag::write::id3v2_editor::parse_lrc(&text).is_empty()
                {
                    return Err(ApiError::bad_request(
                        "同步歌词里没有一行带时间轴（形如 [00:12.34]歌词）",
                    ));
                }
                fields.lyrics_timed = Some(text);
            }
            "artists" => fields.artists = Some(as_text_list(value, key)?),
            "genres" => fields.genres = Some(as_text_list(value, key)?),
            "composers" => fields.composers = Some(as_text_list(value, key)?),
            "track" => fields.track = Some(as_number(value, key)?),
            "track_total" => fields.track_total = Some(as_number(value, key)?),
            "disc" => fields.disc = Some(as_number(value, key)?),
            "disc_total" => fields.disc_total = Some(as_number(value, key)?),
            _ => return Err(ApiError::bad_request(format!("未处理的字段：{key}"))),
        }
    }

    // 显式的 `unset` 数组（与「传 null」等价，给批量清空用）。
    if let Some(list) = raw.get("unset") {
        let items = list
            .as_array()
            .ok_or_else(|| ApiError::bad_request("unset 期望字符串数组"))?;
        for item in items {
            let name = item
                .as_str()
                .ok_or_else(|| ApiError::bad_request("unset 期望字符串数组"))?;
            let canonical = ALIASES
                .iter()
                .find(|(alias, _)| *alias == name)
                .map(|(_, c)| *c)
                .unwrap_or(name);
            let unset_key = FIELD_TO_UNSET_KEY
                .iter()
                .find(|(n, _)| *n == canonical)
                .map(|(_, cli)| *cli)
                .ok_or_else(|| ApiError::bad_request(format!("unset 里的未知字段：{name}")))?;
            unset.push(unset_key.to_string());
        }
    }

    // 交给能力层再校验一次：`merge_fields` 只认 UNSET_KEYS，这里挡住拼错的名字。
    for key in &unset {
        if !is_unset_key(key) {
            return Err(ApiError::bad_request(format!("不支持清空的字段：{key}")));
        }
    }
    fields.unset = unset;

    Ok((fields, dry_run, backup))
}

/// `cover` 字段：
///
/// * `null`                         —— **删除**封面
/// * `{ "data": "<base64>" }`      —— **替换**封面（mime 按**文件头**嗅探，不信声明）
/// * `{ "data": "data:image/jpeg;base64,..." }` —— 也收 data URL
///   （前端 `FileReader.readAsDataURL` 拿到的就是这个形状，省得前端再切一刀）
fn parse_cover(value: &Value, fields: &mut WritableFields) -> Result<(), ApiError> {
    if value.is_null() {
        fields.unset_cover = true;
        return Ok(());
    }
    let obj = value
        .as_object()
        .ok_or_else(|| ApiError::bad_request("cover 期望对象或 null"))?;
    let mut data = obj
        .get("data")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::bad_request("cover.data 期望 base64 字符串"))?;

    // data URL 前缀剥掉（顺便拿到声明的 mime，但下面以魔数为准）。
    if let Some(rest) = data.strip_prefix("data:") {
        if let Some((_, body)) = rest.split_once(',') {
            data = body;
        }
    }
    let bytes = B64
        .decode(data.trim())
        .map_err(|e| ApiError::bad_request(format!("封面的 base64 解不开：{e}")))?;
    if bytes.is_empty() {
        return Err(ApiError::bad_request("封面数据是空的"));
    }
    if bytes.len() > MAX_COVER_BYTES {
        return Err(ApiError::bad_request(format!(
            "封面太大（{:.1} MB），上限 {} MB",
            bytes.len() as f64 / 1048576.0,
            MAX_COVER_BYTES / 1048576
        )));
    }
    // 以魔数判定类型，不信请求里声明的 —— 与 CLI `--cover` 同一口径。
    let mime = sniff_image_mime(&bytes)
        .ok_or_else(|| ApiError::bad_request("封面不是 JPEG / PNG / GIF（按文件头判断）"))?;
    fields.replace_cover = Some(Picture {
        mime_type: mime,
        pic_type: 3, // 3 = Cover (front)，与 CLI 一致
        description: "front".to_string(),
        data: bytes,
    });
    Ok(())
}

/// 把标签 JSON 化（编辑器初值）。
///
/// 全部取**文件值** —— 这个编辑器改的就是文件，展示库里的值再提交会把文件里原本的
/// 内容静默覆盖掉。
///
/// 歌词给两份且**互不派生**：`lyrics` 来自 `USLT`（Vorbis 是 `LYRICS` 键），
/// `lyrics_timed` 来自 `SYLT`（LRC 文本）。以前这里只给一份从 `lyrics_timed`
/// 削掉时间轴算出来的纯文本，界面还写着「文件内嵌的歌词」—— 等于对着用户说假话。
fn tags_json(meta: &AudioMetadata) -> Value {
    json!({
        "title": meta.title,
        "artists": meta.artists,
        "album": meta.albums.iter().map(|s| s.trim()).find(|s| !s.is_empty()),
        "album_artist": meta.album_artist,
        "track": meta.track,
        "track_total": meta.track_total,
        "disc": meta.disc,
        "disc_total": meta.disc_total,
        "year": meta.year,
        "genres": meta.genres,
        "composers": meta.composers,
        "comment": meta.comment,
        "lyrics": meta.lyrics,
        "lyrics_timed": meta.lyrics_timed,
        "has_cover": !meta.pictures.is_empty(),
        // 封面只给「有没有」与类型，不给字节 —— 图片由 /api/songs/{id}/cover 取。
        "cover_mime": meta.pictures.first().map(|p| p.mime_type.clone()),
    })
}

fn diff_json(result: &crate::service::EditResult) -> Value {
    let diffs: Vec<Value> = result
        .diffs
        .iter()
        .map(|d| json!({ "key": d.key, "before": d.before, "after": d.after }))
        .collect();
    json!({
        "song_id": result.song_id,
        "file_name": result.file_name,
        "diffs": diffs,
        // 封面操作单独给一个字段：引擎的 diff 只比张数，换封面是 1 → 1、没有 diff 行。
        "cover_op": match result.cover_op {
            Some(CoverOp::Replace) => Some("replace"),
            Some(CoverOp::Remove) => Some("remove"),
            None => None,
        },
        "changed": result.has_changes(),
        "applied": result.applied,
    })
}

/// 服务层错误 → HTTP。**不把文件系统原始报错透出去**，只把中文摘要给客户端。
fn map_error(e: TagEditError) -> ApiError {
    match e {
        TagEditError::NotFound => ApiError::not_found("请求的歌曲不存在"),
        TagEditError::Write(msg) => ApiError::bad_request(format!("写入标签失败：{msg}")),
        TagEditError::Read(msg) => ApiError::internal(format!("读取标签失败：{msg}")),
        TagEditError::Db(msg) => ApiError::internal(format!("数据库操作失败：{msg}")),
        TagEditError::Io(msg) => ApiError::internal(msg),
    }
}

/// POST /api/songs/{id}/scrape —— **只查不写**地问插件：这首歌该是什么标签。
///
/// 给标签编辑页的「刮削」按钮用。与批量刮削（`POST /api/scrape`）的关键差别：
///
/// * **不落库、不写文件、不改 `scrape_status`** —— 结果只是一份待用户确认的提议。
///   批量那条会直接覆盖原文件（不可撤销），编辑页要的是「先看看」。
/// * **返回低于阈值的备选**：批量路径里 confidence < 0.80 当未命中，这里交给用户判断。
/// * **问完所有插件**（批量为「命中即停」），结果**按插件分组**返回 ——
///   用户要比较的就是「各个源怎么说」，扁平成一个列表就看不出这一点了。
/// * 未命中时把**插件给的中文原因**原样带回（如「候选里没有一条能和本地歌手或时长对上」），
///   它直接告诉用户该先改哪个字段，比一句「刮削失败」有用得多。
///
/// 权限与 `/api/scrape` 同档（admin）—— 它会发起外部网络请求，且**每个插件都会跑**。
pub async fn query_scrape(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(raw_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&raw_id)?;
    // 取当前生效的执行器（插件开关 / 重载会换掉它，两者共享同一份插件池）。
    let runner = state.scrape_runner();
    // 插件调用是同步阻塞的（子进程 + 网络，可能几十秒），必须挪出 reactor。
    let query = tokio::task::spawn_blocking(move || runner.service().query_song(id))
        .await
        .map_err(|e| ApiError::internal(format!("刮削查询任务异常退出：{e}")))?
        .map_err(|e| match e {
            crate::service::ScrapeError::SongNotFound { .. } => ApiError::not_found("请求的歌曲不存在"),
            other => ApiError::internal(other.to_string()),
        })?;

    // 按插件分组，**保留配置里的插件顺序**（即优先级顺序）——
    // 界面据此展示「先试哪个、谁的答案更可信」，重排就没这个信息了。
    let plugins: Vec<Value> = query
        .plugins
        .iter()
        .map(|attempt| {
            json!({
                "plugin": attempt.plugin,
                // 候选按 confidence 降序 —— 界面把 `[0]` 当默认选中。
                "candidates": attempt.candidates.iter().map(proposal_json).collect::<Vec<_>>(),
                "note": attempt.note,
            })
        })
        .collect();

    Ok(Json(json!({ "plugins": plugins })))
}

/// 提议 → JSON。
///
/// `tags` 只列插件**确实给出**的字段：缺省（`Absent`）与「空字符串」都不出现 ——
/// 它们的语义是「不修改」，前端不该把它们当成「要写成空」。
/// `Clear`（插件显式要求清空）翻成 `null`，前端据此才知道那是「清掉」而不是「没给」。
fn proposal_json(p: &crate::service::ScrapeProposal) -> Value {
    use crate::plugin::protocol::TagValue;

    let mut tags = serde_json::Map::new();
    let mut put = |key: &str, value: TagValue| match value {
        TagValue::Text(text) if !text.trim().is_empty() => {
            tags.insert(key.to_string(), Value::String(text));
        }
        TagValue::Number(n) => {
            tags.insert(key.to_string(), json!(n));
        }
        TagValue::Clear => {
            tags.insert(key.to_string(), Value::Null);
        }
        // Absent 与空文本都是「不修改」—— 两者都不出现在结果里。
        TagValue::Absent | TagValue::Text(_) => {}
    };
    put("title", p.tags.title.clone());
    put("artist", p.tags.artist.clone());
    put("album", p.tags.album.clone());
    put("year", p.tags.year.clone());
    put("genre", p.tags.genre.clone());
    put("track", p.tags.track.clone());

    // 封面内联成 data URL，前端直接塞进 <img>/封面槽位，一整套现成管道。
    // 超过上限（8 MB）就不内联 —— 反正回传时 PATCH 也会拒，不如在这里就说清楚。
    let cover = p.cover.as_ref().and_then(|pic| {
        if pic.data.len() > crate::service::max_embed_cover_bytes() {
            return None;
        }
        let b64 = B64.encode(&pic.data);
        Some(json!({
            "mime": pic.mime_type,
            "size": pic.data.len(),
            "data": format!("data:{};base64,{}", pic.mime_type, b64),
        }))
    });
    let cover_skipped = p.cover.as_ref().is_some_and(|pic| pic.data.len() > crate::service::max_embed_cover_bytes());

    json!({
        "confidence": p.confidence,
        "meets_threshold": p.meets_threshold,
        "source": p.source,
        "tags": tags,
        "lyrics": p.lyrics,
        "cover": cover,
        // 封面太大没收进来时给一句实话，免得用户以为插件没给封面。
        "cover_skipped": cover_skipped,
    })
}

/// GET /api/songs/{id}/tags/cover —— **文件内嵌**封面（不是专辑那张）。
///
/// 为什么另开一条而不是复用 `/api/songs/{id}/cover`：那条**优先返回专辑表里的封面**
/// （见 `routes::cover` 的数据来源表）。对列表 / 播放页那样挺好，但对**标签编辑器**
/// 是误导 —— 用户以为在看文件的封面，实际看到的是专辑那张，换掉以后界面也不变。
///
/// 文件里没有内嵌封面 → 404（界面显示「无内嵌封面」并提示专辑有封面）。
pub async fn file_cover(
    _auth: AuthUser,
    State(state): State<AppState>,
    Path(raw_id): Path<String>,
) -> ApiResult<axum::response::Response> {
    let id = parse_id(&raw_id)?;
    let found = super::library::run_db(std::sync::Arc::clone(&state.db), move |conn| {
        Ok(crate::db::repos::songs::get(conn, id, false)?)
    })
    .await?;
    let Some(song) = found else {
        return Err(ApiError::not_found("请求的歌曲不存在"));
    };

    let roots = state.library.roots_strings();
    let path = song.file_path;
    let extracted = tokio::task::spawn_blocking(move || {
        super::cover::extract_from_file(&roots, &path)
    })
    .await
    .map_err(|join| ApiError::internal(format!("封面提取任务异常退出：{join}")))??;

    match extracted {
        Some(image) => super::cover::cover_response(image, super::cover::CACHE_NO_STORE, None),
        None => Err(ApiError::not_found("这个文件没有内嵌封面")),
    }
}

/// GET /api/songs/{id}/tags —— 当前**文件**标签（登录即可）。
pub async fn get_tags(
    _auth: AuthUser,
    State(state): State<AppState>,
    Path(raw_id): Path<String>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&raw_id)?;
    let service = std::sync::Arc::clone(&state.tag_edit);
    let result = tokio::task::spawn_blocking(move || {
        let (song, meta) = service.current(id)?;
        Ok::<_, TagEditError>((song, meta))
    })
    .await
    .map_err(|e| ApiError::internal(format!("读取标签任务失败：{e}")))?
    .map_err(map_error)?;

    let (song, meta) = result;
    Ok(Json(json!({
        "song_id": song.id,
        "file": {
            // 只给文件名，**不给绝对路径** —— 与 song_json 不暴露 file_path 同口径。
            "name": std::path::Path::new(&song.file_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(""),
            "format": song.format,
            "size": song.file_size,
        },
        "tags": tags_json(&meta),
    })))
}

/// PATCH /api/songs/{id}/tags —— 预览（默认）或应用标签改动（**仅 admin**）。
pub async fn patch_tags(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(raw_id): Path<String>,
    body: Option<Json<Value>>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&raw_id)?;
    let (fields, dry_run, backup) = parse_fields(body.as_ref().map(|Json(v)| v))?;

    let service = std::sync::Arc::clone(&state.tag_edit);
    let result = tokio::task::spawn_blocking(move || {
        if dry_run {
            service.preview(id, fields)
        } else {
            service.apply(id, fields, backup)
        }
    })
    .await
    .map_err(|e| ApiError::internal(format!("标签编辑任务失败：{e}")))?
    .map_err(map_error)?;

    // 日志：写盘是重操作，事后必须能查「谁在什么时候改了哪首歌」。
    if result.applied {
        let mut keys: Vec<&str> = result.diffs.iter().map(|d| d.key.as_str()).collect();
        // 封面不在 diffs 里（引擎只比张数，换封面是 1 → 1），漏掉会记成「0 处改动」。
        match result.cover_op {
            Some(crate::service::CoverOp::Replace) => keys.push("cover=替换"),
            Some(crate::service::CoverOp::Remove) => keys.push("cover=移除"),
            None => {}
        }
        crate::serverlog::info(
            "tags",
            format!(
                "手工编辑曲目 {}（{}）：共 {} 处改动：{}",
                result.song_id,
                result.file_name,
                keys.len(),
                if keys.is_empty() {
                    // 理论上到不了这里（applied 就说明有改动），留一句兜底比空着强。
                    "（无）".to_string()
                } else {
                    keys.join("、")
                }
            ),
        );
    }

    // 封面变了 → 专辑表里那张（刮削写进去的、或读文件时回填的）**必须失效**。
    //
    // 否则列表页的 `GET /api/songs/{id}/cover` 会继续优先返回 `albums.cover_data`
    // 里那张旧图，用户「换了封面、列表没变」—— 实测踩到过。清空之后，下一次读会
    // 重新从文件里抽封面并回填，两个端点就一致了。
    //
    // 失败只记日志：封面换好了但专辑缓存没清，属于「显示旧图」，不该让整个写盘回滚。
    if result.applied && result.cover_op.is_some() {
        let song_id = result.song_id;
        let db = std::sync::Arc::clone(&state.db);
        let cover_dir = state.config.audio.cover_dir.clone();
        let _ = tokio::task::spawn_blocking(move || {
            // 先删封面缓存文件：文件里的图已经换了，缓存的旧图再被读到就会说谎。
            // 删了之后下一次 `GET /cover` 会重新从文件抽并重建缓存。
            let _ = std::fs::remove_file(
                std::path::Path::new(&cover_dir).join(format!("{song_id}.img")),
            );
            let Ok(conn) = db.acquire() else { return };
            let Ok(Some(song)) = crate::db::repos::songs::get(&conn, song_id, false) else { return };
            if let Some(album_id) = song.album_id {
                if let Err(e) = crate::db::repos::albums::update_cover(&conn, album_id, None, None) {
                    crate::serverlog::warn(
                        "tags",
                        format!("清空专辑 {album_id} 的封面缓存失败（列表可能仍显示旧图）：{e:?}"),
                    );
                }
            }
        })
        .await;
    }

    Ok(Json(diff_json(&result)))
}

// ─────────────────────────────────────────────────────────────────────────────
// 测试：请求体解析（纯函数，不碰数据库 / 磁盘）
//
// 这一段最容易写错的是**三种语义的区分**：不传 = 保持原样、传 null = 清空、
// 传值 = 设为该值。JSON 的 null 与「键不存在」在 serde 里都是 None（除非用
// Option<Option<T>>），所以必须自己按 `Value` 判，下面每个用例都对着这一点。
// ─────────────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(v: Value) -> Result<(WritableFields, bool, bool), ApiError> {
        parse_fields(Some(&v))
    }

    #[test]
    fn empty_fields_keeps_everything_and_defaults_to_dry_run() {
        let (f, dry, backup) = parse(json!({ "fields": {} })).expect("应解析成功");
        assert!(f.title.is_none(), "没点名 = 保持原样");
        assert!(f.artists.is_none());
        assert!(f.track.is_none());
        assert!(f.unset.is_empty());
        assert!(dry, "dry_run 默认必须是 true —— 忘了传也不能误写文件");
        assert!(!backup);
    }

    #[test]
    fn null_means_clear_and_is_distinct_from_absent() {
        let (f, _, _) = parse(json!({ "fields": { "title": null, "comment": null } })).expect("应解析成功");
        // null → 进 unset（清空），而不是「设为空串」
        assert!(f.title.is_none());
        assert!(f.unset.contains(&"title".to_string()));
        assert!(f.unset.contains(&"comment".to_string()));
        // 没点名的仍在 unset 之外
        assert!(!f.unset.contains(&"artists".to_string()));
    }

    #[test]
    fn values_are_set_and_aliases_are_accepted() {
        let (f, _, _) = parse(json!({
            "fields": {
                "title": "新标题",
                "artist": ["A", "B"],       // 单数别名 → artists
                "genre": "摇滚",             // 单值也能当列表
                "track": 3,
                "track_total": 12,
                "year": 2015,               // 数字也收
            }
        }))
        .expect("应解析成功");
        assert_eq!(f.title.as_deref(), Some("新标题"));
        assert_eq!(f.artists, Some(vec!["A".to_string(), "B".to_string()]));
        assert_eq!(f.genres, Some(vec!["摇滚".to_string()]));
        assert_eq!(f.track, Some(3));
        assert_eq!(f.track_total, Some(12));
        assert_eq!(f.year.as_deref(), Some("2015"));
    }

    #[test]
    fn album_is_singular_on_the_wire() {
        // 界面只有一个「专辑」输入框，内部是 albums: Vec
        let (f, _, _) = parse(json!({ "fields": { "album": "新专辑" } })).expect("应解析成功");
        assert_eq!(f.albums, Some(vec!["新专辑".to_string()]));
    }

    #[test]
    fn explicit_unset_array_works() {
        let (f, _, _) = parse(json!({ "fields": { "unset": ["comment", "genre"] } })).expect("应解析成功");
        assert!(f.unset.contains(&"comment".to_string()));
        // genre 是别名，映射到 CLI 的 "genre"
        assert!(f.unset.contains(&"genre".to_string()));
    }

    #[test]
    fn unknown_field_is_rejected_not_ignored() {
        // 拼错字段名必须报错 —— 静默忽略会变成「保存成功了但没生效」
        assert!(parse(json!({ "fields": { "titel": "x" } })).is_err());
    }

    #[test]
    fn wrong_type_is_rejected() {
        assert!(parse(json!({ "fields": { "track": "三" } })).is_err());
        assert!(parse(json!({ "fields": { "title": true } })).is_err());
    }

    #[test]
    fn dry_run_and_backup_are_read_from_the_root_not_fields() {
        let (_, dry, backup) = parse(json!({ "fields": {}, "dry_run": false, "backup": true }))
            .expect("应解析成功");
        assert!(!dry, "显式 false 才允许写盘");
        assert!(backup);
        // 放进 fields 里是无效的（那是字段区），会被当成未知字段
        assert!(parse(json!({ "fields": { "dry_run": false } })).is_err());
    }

    #[test]
    fn missing_fields_object_is_rejected() {
        assert!(parse(json!({})).is_err());
        assert!(parse(json!({ "dry_run": true })).is_err());
        assert!(parse_fields(None).is_err());
    }

    #[test]
    fn non_bool_dry_run_is_rejected() {
        assert!(parse(json!({ "fields": {}, "dry_run": "yes" })).is_err());
    }
}

/// 刮削提议 → JSON 的测试。
///
/// 这一段盯的是**三态语义在 JSON 上的落法**：插件的 `TagValue` 有四种取值，但界面上只该看到
/// 两种结果 —— 出现（要写这个值）或 `null`（要清空）。把 `Absent`（没提这个字段）或空串
/// 也塞进 JSON，前端就会把「插件没想法」当成「要清成空」，**变成一次静默清空**。
#[cfg(test)]
mod scrape_tests {
    use super::*;
    use crate::plugin::protocol::Tags;
    use crate::service::ScrapeProposal;
    use crate::tag::read::Picture;

    fn proposal(tags: Tags) -> ScrapeProposal {
        ScrapeProposal {
            confidence: 0.9,
            meets_threshold: true,
            source: Some("fake-source".into()),
            tags,
            lyrics: None,
            cover: None,
        }
    }

    #[test]
    fn absent_and_blank_never_reach_the_client() {
        let mut tags = Tags::default();
        tags.title = crate::plugin::protocol::TagValue::Absent;
        tags.artist = crate::plugin::protocol::TagValue::Text("   ".into()); // 全空白 = 不修改
        tags.album = crate::plugin::protocol::TagValue::Text("真专辑".into());
        let json = proposal_json(&proposal(tags));

        let map = json["tags"].as_object().expect("tags 应是对象");
        assert!(!map.contains_key("title"), "Absent 不该出现在结果里：{map:?}");
        assert!(!map.contains_key("artist"), "全空白与 Absent 同义，也不该出现：{map:?}");
        assert_eq!(map["album"], "真专辑");
    }

    #[test]
    fn explicit_clear_is_null_not_missing() {
        // `null` 与「不出现」在前端是两件事：前者是「清掉」，后者是「别动」。必须分得开。
        let mut tags = Tags::default();
        tags.year = crate::plugin::protocol::TagValue::Clear;
        let json = proposal_json(&proposal(tags));
        assert!(json["tags"].as_object().expect("tags").contains_key("year"), "Clear 必须以键存在的方式表达");
        assert_eq!(json["tags"]["year"], Value::Null, "Clear 必须是 null");
    }

    #[test]
    fn track_number_keeps_being_a_number() {
        let mut tags = Tags::default();
        tags.track = crate::plugin::protocol::TagValue::Number(7);
        let json = proposal_json(&proposal(tags));
        assert_eq!(json["tags"]["track"], 7);
        assert!(json["tags"]["track"].is_number(), "音轨应是数字，别被转成字符串");
    }

    #[test]
    fn cover_is_inlined_as_a_data_url() {
        let mut p = proposal(Tags::default());
        p.cover = Some(Picture {
            mime_type: "image/png".into(),
            pic_type: 3,
            description: "front".into(),
            data: vec![0x89, 0x50, 0x4E, 0x47],
        });
        let json = proposal_json(&p);
        let data = json["cover"]["data"].as_str().expect("cover.data");
        assert!(data.starts_with("data:image/png;base64,"), "应是 data URL：{data}");
        assert_eq!(json["cover"]["size"], 4);
        assert_eq!(json["cover_skipped"], false);
    }

    #[test]
    fn oversized_cover_is_flagged_not_silently_dropped() {
        // 超限时不能装作插件没给封面 —— 界面上要能说实话，用户才不会以为插件不行。
        let mut p = proposal(Tags::default());
        let too_big = vec![0u8; crate::service::max_embed_cover_bytes() + 1];
        p.cover = Some(Picture {
            mime_type: "image/jpeg".into(),
            pic_type: 3,
            description: String::new(),
            data: too_big,
        });
        let json = proposal_json(&p);
        assert_eq!(json["cover"], Value::Null, "超限就不内联");
        assert_eq!(json["cover_skipped"], true, "但要如实告诉界面「有封面、只是太大」");
    }
}

#[cfg(test)]
mod cover_tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD as B64;

    /// 最小的「JPEG」：嗅探只看前 3 个魔数字节。
    fn jpeg_b64() -> String {
        let mut bytes = vec![0xFFu8, 0xD8, 0xFF];
        bytes.extend_from_slice(b"pretend-image-payload");
        B64.encode(bytes)
    }

    fn parse(json: Value) -> Result<(WritableFields, bool, bool), ApiError> {
        parse_fields(Some(&json))
    }

    #[test]
    fn cover_null_means_remove() {
        let (f, _, _) = parse(json!({ "fields": { "cover": null } })).expect("应解析成功");
        assert!(f.unset_cover, "cover: null 应表示删除封面");
        assert!(f.replace_cover.is_none());
    }

    #[test]
    fn cover_object_means_replace_and_mime_comes_from_magic_bytes() {
        let (f, _, _) = parse(json!({ "fields": { "cover": { "data": jpeg_b64() } } }))
            .expect("应解析成功");
        let pic = f.replace_cover.expect("应设置了新封面");
        // 声明的 mime 不被采信，按魔数判定
        assert_eq!(pic.mime_type, "image/jpeg");
        assert_eq!(pic.pic_type, 3, "front cover");
        assert!(pic.data.starts_with(&[0xFF, 0xD8, 0xFF]));
    }

    #[test]
    fn cover_accepts_data_url_form() {
        // 前端 FileReader.readAsDataURL 给的就是这个形状，后端直接收，省得前端切
        let url = format!("data:image/jpeg;base64,{}", jpeg_b64());
        let (f, _, _) = parse(json!({ "fields": { "cover": { "data": url } } })).expect("应解析成功");
        assert!(f.replace_cover.is_some());
    }

    #[test]
    fn cover_rejects_bad_base64() {
        assert!(parse(json!({ "fields": { "cover": { "data": "这显然不是 base64!!" } } })).is_err());
    }

    #[test]
    fn cover_rejects_non_image_payload() {
        let not_an_image = B64.encode(b"just some text, no image magic at all");
        assert!(parse(json!({ "fields": { "cover": { "data": not_an_image } } })).is_err());
    }

    #[test]
    fn cover_rejects_empty_payload() {
        assert!(parse(json!({ "fields": { "cover": { "data": "" } } })).is_err());
    }

    #[test]
    fn cover_must_be_object_or_null() {
        assert!(parse(json!({ "fields": { "cover": "image.jpg" } })).is_err());
        assert!(parse(json!({ "fields": { "cover": 42 } })).is_err());
        // 缺 data 也不行
        assert!(parse(json!({ "fields": { "cover": { "mime": "image/jpeg" } } })).is_err());
    }

    #[test]
    fn cover_and_other_fields_can_go_together() {
        let (f, _, _) = parse(json!({
            "fields": { "title": "新标题", "cover": { "data": jpeg_b64() } }
        }))
        .expect("应解析成功");
        assert_eq!(f.title.as_deref(), Some("新标题"));
        assert!(f.replace_cover.is_some());
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/songs/{id} —— **只改数据库**，不碰文件
// ─────────────────────────────────────────────────────────────────────────────

/// 修改一首歌的元数据（**只写数据库**）。
///
/// 与 `PATCH /api/songs/{id}/tags` 的区别：那个是「预览 → 写入文件」，
/// 这个只更新 `songs` 行。两者是**两层**：
///   · 应用层的真相 = 数据库（列表、详情、搜索、播放都读它）
///   · 文件同步 = 另一个显式动作（本接口一个字节都不写文件）
///
/// body 里出现的字段才改，`null` = 清空，没出现的保持原值。
/// 改动返回**更新后的整首歌**（与 `GET /api/songs/{id}` 同一形状），前端不用再取一次。
pub async fn update_song_meta(
    State(state): State<AppState>,
    _admin: AdminUser,
    Path(raw_id): Path<String>,
    Json(body): Json<Value>,
) -> ApiResult<Json<Value>> {
    let id = parse_id(&raw_id)?;
    // 克隆一份：下面整块要 move 进 spawn_blocking 的闭包
    let obj = body
        .as_object()
        .ok_or_else(|| ApiError::bad_request("请求体必须是 JSON 对象"))?
        .clone();
    check_meta_types(&obj)?;

    // 封面：None = 没提这个字段；Some(None) = 清空；Some(Some((bytes, mime))) = 替换。
    let cover = match obj.get("cover") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => Some(Some(parse_db_cover(v)?)),
    };
    let had_cover = cover.is_some();

    let db = Arc::clone(&state.db);
    let updated = run_db(db, move |conn| {
        let Some(mut song) = songs::get(conn, id, false)? else {
            return Ok(None);
        };
        // ① 文本字段：给了就改，null 清空。
        //
        // `artists` / `genres` 也是文本 —— 库里就是一列字符串，多个用 ` / ` 分隔
        // （扫描入库时 `join(" / ")` 写进来的）。这里刻意**不收数组**：
        // 一旦在接口层做「数组 → 拼串」，前端就得在「拆开编辑」和「拼回去」之间
        // 来回转，而歌手名里带逗号（Earth, Wind & Fire）就会被拆错。
        // 界面因此也按原样编辑这一串，不做多值控件。
        for (key, slot) in [
            ("title", &mut song.title),
            ("artists", &mut song.artists),
            ("album_artist", &mut song.album_artist),
            ("genres", &mut song.genres),
            ("lyrics", &mut song.lyrics),
            ("timed_lyrics", &mut song.timed_lyrics),
        ] {
            if let Some(v) = obj.get(key) {
                *slot = v.as_str().map(str::to_string);
            }
        }
        // ② 数字字段
        for (key, slot) in [
            ("year", &mut song.year),
            ("track", &mut song.track),
            ("disc", &mut song.disc),
        ] {
            if let Some(v) = obj.get(key) {
                *slot = v.as_i64();
            }
        }
        // ④ 专辑：库里只存 album_id，给的是一个**名字**，得先 upsert 成专辑行。
        //    必须排在第 ① 之后 —— 专辑是按 (name, album_artist) 找行的，
        //    专辑艺术家刚改过的话，这里用的得是新值。
        if let Some(v) = obj.get("album") {
            let name = v.as_str().map(str::trim).filter(|s| !s.is_empty());
            song.album_id = match name {
                Some(name) => crate::service::library::upsert_album_by(
                    conn,
                    name,
                    song.album_artist.as_deref().unwrap_or(""),
                    song.year,
                )?,
                // 清空专辑：只断开关联，**不删专辑行**（别的曲子可能还在里面）
                None => None,
            };
        }
        // 搜索串必须跟着重建，否则改了标题搜不到
        song.search_text = rebuild_search_text_db(conn, &song)?;
        songs::update_tags(conn, &song)?;
        // ③ 封面（2026-11-06）：和文本字段一样，「保存到数据库」就落库。
        //    只写 song_covers 这一张表 —— 不动专辑封面，也不碰文件。
        match &cover {
            Some(Some((data, mime))) => {
                crate::db::repos::song_covers::put(conn, id, data, mime)?;
            }
            Some(None) => {
                crate::db::repos::song_covers::delete(conn, id)?;
            }
            None => {}
        }
        // 改了专辑名之后旧专辑可能已经没人引用 —— 清掉空专辑，别在「专辑」页留 0 首的空壳。
        albums::delete_orphans(conn)?;
        // 出口形状与 GET /api/songs/{id} 完全一致（含专辑名与歌词）
        let mut rows = super::library::songs_json(conn, std::slice::from_ref(&song), true);
        Ok(rows.pop())
    })
    .await?;

    match updated {
        Some(song) => {
            // 封面变了 → 把「从文件抽出来」的那份缓存删掉。
            // 不清的话：用户清空数据库封面后，GET /cover 会退到缓存文件，看到的还是旧图。
            if had_cover {
                let cover_dir = state.config.audio.cover_dir.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    let _ = std::fs::remove_file(
                        std::path::Path::new(&cover_dir).join(format!("{id}.img")),
                    );
                })
                .await;
            }
            Ok(Json(json!({ "song": song })))
        }
        None => Err(ApiError::not_found("请求的歌曲不存在")),
    }
}

/// 解析 PATCH 请求体里的 cover：base64 / data URL → (字节, MIME)。
///
/// 与写文件那条路的 parse_cover 同一套口径：**MIME 按文件头嗅探**，不信声明；
/// 上限用 MAX_COVER_BYTES。区别只在于它不产出 Picture，而是直接落库。
fn parse_db_cover(value: &Value) -> Result<(Vec<u8>, String), ApiError> {
    let mut data = value
        .as_object()
        .and_then(|o| o.get("data"))
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::bad_request("cover.data 期望 base64 字符串"))?;
    if let Some(rest) = data.strip_prefix("data:") {
        if let Some((_, body)) = rest.split_once(',') {
            data = body;
        }
    }
    let bytes = B64
        .decode(data.trim())
        .map_err(|e| ApiError::bad_request(format!("封面的 base64 解不开：{e}")))?;
    if bytes.is_empty() {
        return Err(ApiError::bad_request("封面数据是空的"));
    }
    if bytes.len() > MAX_COVER_BYTES {
        return Err(ApiError::bad_request(format!(
            "封面太大（{:.1} MB），上限 {} MB",
            bytes.len() as f64 / 1048576.0,
            MAX_COVER_BYTES / 1048576
        )));
    }
    let mime = sniff_image_mime(&bytes)
        .ok_or_else(|| ApiError::bad_request("封面不是 JPEG / PNG / GIF（按文件头判断）"))?;
    Ok((bytes, mime.to_string()))
}

/// 请求体类型校验。
///
/// 为什么要单独做一遍：`Value::as_str()` / `as_i64()` 拿不到值就返回 None，
/// 而这里 None 的语义是**清空**。于是 `{"track": "三"}` 会被静默当成 track = null，
/// 用户看到「保存成功」、数字却没了。宁可 400。
fn check_meta_types(obj: &serde_json::Map<String, Value>) -> Result<(), ApiError> {
    const TEXT: &[&str] = &[
        "title",
        "artists",
        "album",
        "album_artist",
        "genres",
        "lyrics",
        "timed_lyrics",
    ];
    const NUMS: &[&str] = &["year", "track", "disc"];
    // 封面按**字节**存，形状和文本 / 数字都不一样：null 或 { data }。
    const SPECIAL: &[&str] = &["cover"];

    for (key, value) in obj {
        if !TEXT.contains(&key.as_str())
            && !NUMS.contains(&key.as_str())
            && !SPECIAL.contains(&key.as_str())
        {
            return Err(ApiError::bad_request(format!(
                "未知字段：{key}（可用：{}）",
                [TEXT, NUMS, SPECIAL].concat().join(", ")
            )));
        }
        if SPECIAL.contains(&key.as_str()) {
            if value.is_null() {
                continue;
            }
            let ok = value
                .as_object()
                .and_then(|o| o.get("data"))
                .is_some_and(Value::is_string);
            if !ok {
                return Err(ApiError::bad_request(
                    "字段 cover 期望 { data: <base64> } 或 null",
                ));
            }
            continue;
        }
        if value.is_null() {
            continue;
        }
        if TEXT.contains(&key.as_str()) && !value.is_string() {
            return Err(ApiError::bad_request(format!("字段 {key} 期望字符串或 null")));
        }
        if NUMS.contains(&key.as_str()) && value.as_i64().is_none() {
            return Err(ApiError::bad_request(format!("字段 {key} 期望整数或 null")));
        }
    }
    Ok(())
}

/// 按 `songs` 行重建 search_text（标题 / 歌手 / 专辑艺术家 / 专辑 / 流派 + 文件名主干）。
fn rebuild_search_text_db(conn: &rusqlite::Connection, song: &Song) -> RepoResult<Option<String>> {
    let mut parts: Vec<String> = Vec::new();
    let mut push = |s: &str| {
        let t = s.trim();
        if !t.is_empty() && !parts.iter().any(|x| x == t) {
            parts.push(t.to_string());
        }
    };
    if let Some(v) = song.title.as_deref() { push(v); }
    if let Some(v) = song.artists.as_deref() { push(v); }
    if let Some(v) = song.album_artist.as_deref() { push(v); }
    if let Some(v) = song.genres.as_deref() { push(v); }
    if let Some(album_id) = song.album_id {
        if let Some(album) = albums::get(conn, album_id)? {
            push(&album.name);
        }
    }
    if let Some(stem) = std::path::Path::new(&song.file_path)
        .file_stem()
        .and_then(|s| s.to_str())
    {
        push(stem);
    }
    Ok(if parts.is_empty() { None } else { Some(parts.join(" ")) })
}

#[cfg(test)]
mod meta_tests {
    use super::*;

    fn check(body: Value) -> Result<(), ApiError> {
        check_meta_types(body.as_object().expect("应是对象"))
    }

    #[test]
    fn valid_body_passes() {
        check(json!({
            "title": "新标题",
            "artists": "A / B",
            "album": "新专辑",
            "year": 2015,
            "track": 3,
            "lyrics": null,
        }))
        .expect("应通过");
    }

    #[test]
    fn null_is_allowed_for_every_field() {
        // null = 清空，每个字段都得能传
        for key in [
            "title", "artists", "album", "album_artist", "genres", "lyrics", "timed_lyrics",
            "year", "track", "disc",
        ] {
            // 注意 `(key)` 的括号：不带括号时 json! 会把 `key` 当字面量键名 "key"。
            assert!(check(json!({ (key): null })).is_ok(), "{key} 传 null 应通过");
        }
    }

    #[test]
    fn wrong_types_are_rejected_not_coerced_to_null() {
        // 关键：`as_i64()` 拿不到值就是 None，而 None 在这里等于「清空」。
        // 不在这里挡住的话，`{"track": "三"}` 会静默把音轨清掉还回「保存成功」。
        assert!(check(json!({ "track": "三" })).is_err(), "字符串不能被当成数字");
        assert!(check(json!({ "track": 3.5 })).is_err(), "小数不是整数");
        assert!(check(json!({ "title": 42 })).is_err(), "数字不能当标题");
        assert!(check(json!({ "artists": ["A", "B"] })).is_err(), "artists 只收字符串（库里的形状）");
    }

    #[test]
    fn unknown_field_is_rejected() {
        // 拼错字段名必须报错，不能「保存成功但没生效」
        assert!(check(json!({ "titel": "x" })).is_err());
    }
}
