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
use crate::server::fetch_progress::FetchStage;
use crate::service::fetch::FetchService;
use crate::tag::write::intent::WritableFields;

use super::library::{parse_id, run_db};

/// staging 根目录：与 music.db 同级的 staging/ —— **不在任何曲库根里**，扫描器看不到。
fn staging_root(state: &AppState) -> PathBuf {
    // ⚠️ 必须转成**绝对路径**再落库：`database.path` 常是 `./tmp/music.db` 这种相对路径，
    // 直接拼出来的 staging 路径会被原样写进 fetch_candidates，进程 cwd 一变就全失效。
    let db = Path::new(&state.config.database.path);
    let parent = db.parent().unwrap_or_else(|| Path::new("."));
    let abs = if parent.is_absolute() {
        parent.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(parent))
            .unwrap_or_else(|_| parent.to_path_buf())
    };
    let joined = abs.join("staging");
    std::fs::canonicalize(&joined).unwrap_or(joined)
}

/// 按当前注册表组装一次 FetchService。
///
/// 没存进 AppState 的原因：下载是低频动作（人点一下才跑），而 provider 池的冷却 / 熔断
/// 对「一次请求」没有意义；真要长期复用再升级成槽位。
/// 同上，但把进度推进到 `request_id` 那条记录上（0 = 不记进度，给只测链路的老调用方用）。
pub(crate) fn build_service_for(state: &AppState, request_id: i64) -> FetchService {
    let registry = match state.plugins.lock() {
        Ok(guard) => guard.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    };
    // provider 也要服从「插件开关」：关掉的下载插件不该还被调用。
    // 开关是按文件名存的，所以要用 provider_files() 那一份映射来比对。
    let disabled = crate::server::plugins::disabled_files(&state.db).unwrap_or_default();
    let providers: Vec<_> = registry
        .provider_files()
        .into_iter()
        .zip(registry.providers().iter().cloned())
        .filter(|(file, _)| !disabled.contains(file))
        .map(|(_, plugin)| plugin)
        .collect();
    let tracker = Arc::clone(&state.fetch_progress);
    FetchService::new(
        Arc::clone(&state.db),
        providers,
        state.scrape_runner(),
        staging_root(state),
        Duration::from_secs(state.config.scrape.task_timeout_sec.max(1)),
        Box::new(move |stage, detail| {
            if request_id > 0 {
                tracker.set(request_id, stage, detail);
            }
        }),
    )
}


/// 候选文件里的标签 → 给确认页看的 JSON。
///
/// 详情接口和改标签接口都要这一份，**只写一次**：以前各写一遍，加字段必漏一处。
fn tags_json(m: &crate::tag::read::AudioMetadata) -> serde_json::Value {
    json!({
        "title": m.title,
        "artists": m.artists,
        "albums": m.albums,
        "album_artist": m.album_artist,
        "year": m.year,
        "genres": m.genres,
        "track": m.track,
        "disc": m.disc,
        "duration_ms": m.duration_ms,
        "bitrate_bps": m.bitrate_bps,
        "sample_rate": m.sample_rate,
        "bits_per_sample": m.bits_per_sample,
        "has_lyrics": m.lyrics.is_some(),
        "has_lyrics_timed": m.lyrics_timed.is_some(),
        "cover_count": m.pictures.len(),
        // 歌词原文：确认页要能直接读到，不能只给「有/没有」一个布尔值
        "lyrics": m.lyrics,
        "lyrics_timed": m.lyrics_timed,
    })
}

fn candidate_json(c: &FetchCandidate) -> serde_json::Value {
    json!({
        "id": c.id,
        "request_id": c.request_id,
        "provider": c.provider,
        // 音源原始链接：人靠它核对「下的是不是这首」
        "source_url": c.source_url,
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
    let service = build_service_for(&state, id);
    if !service.has_providers() {
        return Err(ApiError::service_unavailable(
            "未配置下载（provider）插件，无法自动获取",
        ));
    }

    // 同一条请求只允许一个下载在跑：连点两下 / 自动+手动会白下一遍，
    // 而且 B 站本来就容易限流。进度表里已有未结束的记录 → 409。
    if state.fetch_progress.is_running(id) {
        return Err(ApiError::conflict("这条请求已经在下载了，等它跑完"));
    }
    run_in_background(state, service, id, "手动");

    Ok(Json(json!({ "started": true, "request_id": id })))
}

/// 在独立 OS 线程里跑一次下载，并把进度推进到收尾状态。
///
/// 手动触发和自动触发**共用这一个**：以前两处各写一遍「begin → spawn → set → 记日志」，
/// 只有日志文案不同，改一处必漏一处。
fn run_in_background(state: AppState, service: FetchService, request_id: i64, how: &'static str) {
    // 进度记录由调用方 claim / begin 好了，这里只推进度。
    let tracker = Arc::clone(&state.fetch_progress);
    std::thread::spawn(move || {
        let result = service.fetch(request_id);
        match &result {
            Ok(_) => tracker.set(request_id, FetchStage::Review, None),
            Err(e) => tracker.set(request_id, FetchStage::Failed, Some(e.to_string())),
        }
        match result {
            Ok(c) => crate::serverlog::info(
                "fetch",
                format!("请求 {request_id} 下载完成（{how}，{}）：候选 {}", c.provider, c.id),
            ),
            Err(e) => crate::serverlog::warn(
                "fetch",
                format!("请求 {request_id} 获取失败（{how}）：{e}"),
            ),
        }
    });
}

async fn exist_request(state: &AppState, id: i64) -> Result<(), ApiError> {
    let found = run_db(Arc::clone(&state.db), move |conn| Ok(requests::get(conn, id)?.is_some())).await?;
    if found {
        Ok(())
    } else {
        Err(ApiError::not_found("请求的点歌不存在"))
    }
}

/// GET /api/requests/progress?ids=1,2,3 —— **一次**拿回多条请求的进度与待确认候选。
///
/// 为什么要有：前端原来对每条待处理请求每 1.5 秒发两个请求（进度 + 候选），
/// 待处理攒到 20 条就是每秒 26 个请求，纯自己打自己。现在一次请求解决全部。
pub async fn progress_batch(
    _admin: AdminUser,
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> ApiResult<Json<serde_json::Value>> {
    let ids: Vec<i64> = q
        .get("ids")
        .map(|raw| raw.split(',').filter_map(|p| p.trim().parse::<i64>().ok()).collect())
        .unwrap_or_default();

    // **一次**查询取回所有这些请求的待确认候选（以前是每个 id 一次 run_db，
    // 20 条待处理就是每 1.5 秒 20 次阻塞查询 —— 把放大从 HTTP 挪到数据库没意义）。
    let lookup = ids.clone();
    let reviews = run_db(Arc::clone(&state.db), move |conn| {
        let mut map: std::collections::HashMap<i64, FetchCandidate> = std::collections::HashMap::new();
        for id in lookup {
            if let Some(c) = fetch_candidates::latest_review(conn, id)? {
                map.insert(id, c);
            }
        }
        Ok(map)
    })
    .await?;

    let items: Vec<serde_json::Value> = ids
        .iter()
        .map(|id| {
            json!({
                "request_id": id,
                "progress": state.fetch_progress.get(*id).map(|p| p.to_json()),
                "review": reviews.get(id).map(candidate_json),
            })
        })
        .collect();
    Ok(Json(json!({ "items": items })))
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

/// 把标签值变成安全的**单个**路径片段：去掉分隔符、控制字符、首尾点和空格。
///
/// 歌手 / 歌名来自插件（外部数据），直接拼路径就是路径穿越：../../etc 或 /abs
/// 会写到曲库外面。这里只保留常规字符，分隔符一律换成下划线。
fn safe_path_component(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    // 单段文件名上限 80 字符：太长的标题会让某些文件系统直接报错
    trimmed.chars().take(80).collect::<String>().trim().to_string()
}

/// 目标目录里「这首歌可能已经在了」的路径：`歌 - 歌手.ext`、`歌 - 歌手-2.ext` …
///
/// 只服务于 approve 的**半成品自愈**（文件已进库、请求没结算）。不做模糊匹配：
/// 文件名是按命名规则生成的，按规则枚举就够，乱猜反而会认领别人的歌。
fn find_existing_dest(dir: &Path, name: &str) -> Option<PathBuf> {
    let base = dir.join(name);
    if base.exists() {
        return Some(base);
    }
    let stem = Path::new(name).file_stem()?.to_string_lossy().into_owned();
    let ext = Path::new(name)
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    (2..=20)
        .map(|n| dir.join(format!("{stem}-{n}{ext}")))
        .find(|p| p.exists())
}

/// POST /api/candidates/{id}/approve —— 入库。
///
/// 步骤：**先拿扫描锁** → move 进曲库根 → 扫描（入库）→ 按路径找回 song_id →
/// 关联请求 → done。这是整条链里**唯一**会动曲库的动作。
///
/// 锁必须在动文件之前拿：拿不到（曲库正在扫描）时返回 409，此时**什么都没发生**，
/// 用户重试即可。顺序反过来会留下「文件已进库、请求还 pending」的死结（2026-12-13）。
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

    // ⚠️ 必须用**运行时生效的库根**（数据库权威、config 只是首次种子）。
    // 用 config 的话，设置页改过库根之后这里还会往老路径搬文件 —— 实测把歌搬进了
    // fixtures/，扫描在 data/ 里当然找不到，于是「入库成功但查不到」。
    let root = state
        .library
        .roots()
        .first()
        .map(|p| p.to_string_lossy().into_owned())
        .ok_or_else(|| ApiError::internal("没有生效的曲库根，无法入库"))?;
    let src = PathBuf::from(&candidate.file_path);
    // 入库命名：<歌手>/<歌曲> - <歌手>.<ext>（用户 2026-11-15：下载回来的
    // 文件名是 1794392751834-BV1qD4y1U7fs 这种，要按歌手归目录、文件名叫「歌曲 - 歌手」）
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_else(|| "mp3".to_string());
    let artist = candidate
        .artist
        .as_deref()
        .map(safe_path_component)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "未知歌手".to_string());
    let title = candidate
        .title
        .as_deref()
        .map(safe_path_component)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("request-{id}"));
    let name = format!("{title} - {artist}.{ext}");
    let dest_dir = Path::new(&root).join(&artist);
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
    // ⚠️ **先拿扫描锁，再动文件**（2026-12-13 用户截图后改的顺序）。
    //
    // 以前是先 rename 再 claim_scan：曲库正在扫描时（两千多首的库很常见）这里会
    // 409「稍等几秒再点」，可文件**已经搬进曲库了**。留下的残局是：
    //   · staging 里没文件了 → 候选试听 404（界面 0:00 / 0:00）
    //   · 候选仍是 Review、请求仍是 pending → 永远挂在「待处理」里
    //   · 曲库那边下一次自动扫描把歌收进去 → 「明明入库了，请求还在这儿」
    //   · 再点一次报「候选文件已经不在了」→ 点不动也删不掉
    // 先拿锁：拿不到就整件事没发生，用户重试即可。
    let (guard, _progress) = crate::server::auto_scan::claim_scan(&state)
        .map_err(|_| ApiError::conflict("曲库正在扫描，稍等几秒再点「接受并入库」"))?;

    // 半成品自愈：`src` 不在了，但目标位置上有这首歌 —— 那是旧顺序留下的
    // 「文件已进库、请求没结算」。这时别再报错，按那个路径把账结掉。
    let dest = if src.exists() {
        let move_src = src.clone();
        let move_dest = dest.clone();
        tokio::task::spawn_blocking(move || std::fs::rename(&move_src, &move_dest))
            .await
            .map_err(|e| ApiError::internal(format!("移动文件任务失败：{e}")))?
            .map_err(|e| ApiError::internal(format!("移动文件失败：{e}")))?;
        // 文件搬走之后，staging 里这个请求的目录就空了 —— 顺手清掉（删不掉就留着，不影响功能）
        if let Some(dir) = src.parent() {
            let _ = std::fs::remove_dir(dir);
        }
        dest
    } else {
        find_existing_dest(&dest_dir, &name).ok_or_else(|| {
            ApiError::bad_request(
                "候选文件已经不在了（可能被清理过）。点「拒绝」清掉这条，再重新点「搜索下载」",
            )
        })?
    };

    // ⚠️ 必须用 **canonicalize 之后**的路径去查歌：扫描入库存的是规范路径，
    //    而 dest 可能是 /tmp/... 这种软链前缀（macOS 的 /tmp → /private/tmp），
    //    直接拿它查会「入库成功但找不回 song_id」（实测踩到）。
    let dest_str = std::fs::canonicalize(&dest)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| dest.to_string_lossy().into_owned());

    // 扫描入库：扫描锁已经在上面拿到了（不走同一把的话，两个扫描会抢
    // songs.file_path 的唯一索引，其中一方直接 UNIQUE constraint 失败）。
    let library = Arc::clone(&state.library);
    // 用 run_catching_panic 收尾：它会把这次「临时扫描」在任务表里标成 done/failed。
    // 直接 drop(guard) 会被当成「异常退出」—— 每接受一首歌就写一条 ERROR 日志，
    // 任务表里还留下一条永远失败的任务（实测）。
    let outcome = tokio::task::spawn_blocking(move || {
        guard.run_catching_panic(move || match library.scan() {
            Ok(report) => crate::server::jobs::JobOutcome::done(
                crate::server::auto_scan::scan_counters(&report),
                Some(report.to_string()),
            ),
            Err(e) => crate::server::jobs::JobOutcome::failed(e.to_string()),
        })
    })
    .await
    .map_err(|e| ApiError::internal(format!("扫描任务失败：{e}")))?;
    let report = outcome.counters;
    if outcome.status != crate::server::jobs::JobStatus::Done {
        return Err(ApiError::internal(
            outcome.message.unwrap_or_else(|| "扫描失败".to_string()),
        ));
    }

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
            // 这首的标签是**下载阶段就刮好、写进文件**的，扫描入库后直接算「已刮削」。
            // 不打这个标的话，它会出现在「待刮削」里，下次批量刮削再覆盖一遍 ——
            // 而那次大概率是错的（网易云搜不到原曲时最容易写脏）。
            songs::update_scrape_status(conn, song, crate::db::models::ScrapeStatus::Done)?;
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
    // 不再回 added/updated：扫描计数和「这次入库加了几首」不是一回事，
    // 前端也只用 song_id。要扫描统计请查 GET /api/jobs。
    let _ = report;
    Ok(Json(json!({ "ok": true, "song_id": song_id })))
}

/// POST /api/candidates/{id}/reject —— 删掉候选文件（请求回到 pending，可再试）。
pub async fn reject(
    _admin: AdminUser,
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let id = parse_id(&raw_id)?;
    let candidate = load(&state, id).await?;
    // ⚠️ 只有「待确认」能拒绝。已经 approved 的候选，file_path 指向**曲库里的文件**，
    // 不挡的话一次误调用就能把入库的歌删掉（数据丢失）。
    if candidate.status != CandidateStatus::Review {
        return Err(ApiError::bad_request(
            "这条候选已经处理过了；已入库的歌请用歌曲编辑页处理",
        ));
    }
    let path = PathBuf::from(&candidate.file_path);
    let deleted = tokio::task::spawn_blocking(move || {
        let r = std::fs::remove_file(&path);
        if r.is_ok() {
            if let Some(dir) = path.parent() {
                let _ = std::fs::remove_dir(dir);
            }
        }
        r
    })
    .await;
    match deleted {
        Ok(Ok(())) => {}
        // 文件不在了不算错（可能被清理过），但要留痕，否则 staging 里的垃圾永远没人知道
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => {}
        Ok(Err(e)) => crate::serverlog::warn("fetch", format!("拒绝候选 {id} 时删文件失败：{e}")),
        Err(e) => crate::serverlog::warn("fetch", format!("拒绝候选 {id} 的删除任务失败：{e}")),
    }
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
    let service = build_service_for(&state, request_id);
    if !service.has_providers() {
        return;
    }
    // 自动触发也要遵守「一条请求一个下载」（claim 是原子的）
    if !state.fetch_progress.claim(request_id) {
        return;
    }
    run_in_background(state, service, request_id, "自动");
}

/// GET /api/requests/{id}/fetch-progress —— 「搜索下载」走到哪一步了。
///
/// 没有记录 = 这条请求没在下载（从来没跑过，或进程重启后忘了）。
pub async fn fetch_progress(
    _admin: AdminUser,
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let id = parse_id(&raw_id)?;
    Ok(Json(match state.fetch_progress.get(id) {
        Some(p) => p.to_json(),
        None => serde_json::json!(null),
    }))
}

/// GET /api/candidates/{id} —— 确认页用的**完整信息**（全部来自 staging 文件本身）。
///
/// 和列表接口的差别：这里把文件里读出来的标签、封面、有没有歌词都摊开，
/// 让人在入库前看清「这首歌到底会以什么样子进库」。
pub async fn candidate_detail(
    _admin: AdminUser,
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let id = parse_id(&raw_id)?;
    let candidate = load(&state, id).await?;
    let path = PathBuf::from(&candidate.file_path);
    let meta = tokio::task::spawn_blocking(move || crate::tag::read::read_tags(&path))
        .await
        .map_err(|e| ApiError::internal(format!("读标签任务失败：{e}")))?
        .ok();

    let tags = meta.as_ref().map(tags_json).unwrap_or(serde_json::Value::Null);

    Ok(Json(json!({
        "candidate": candidate_json(&candidate),
        "tags": tags,
    })))
}

/// GET /api/candidates/{id}/cover —— 候选文件里嵌的封面（媒体子路由，<img src> 用）。
pub async fn candidate_cover(
    _admin: AdminUser,
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> ApiResult<Response> {
    let id = parse_id(&raw_id)?;
    let candidate = load(&state, id).await?;
    let path = PathBuf::from(&candidate.file_path);
    let data = tokio::task::spawn_blocking(move || {
        crate::tag::read::read_tags(&path).ok().and_then(|m| {
            m.pictures
                .into_iter()
                .next()
                .map(|p| (p.data, p.mime_type))
        })
    })
    .await
    .map_err(|e| ApiError::internal(format!("读封面任务失败：{e}")))?
    .ok_or_else(|| ApiError::not_found("这条候选没有封面"))?;

    let mime = if data.1.is_empty() {
        crate::tag::write::intent::sniff_image_mime(&data.0)
            .unwrap_or_else(|| "image/jpeg".to_string())
    } else {
        data.1
    };
    let mut response = Response::new(Body::from(data.0));
    let h = response.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime).map_err(|e| ApiError::internal(e.to_string()))?,
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(response)
}

/// PATCH /api/candidates/{id}/tags —— 入库前改字段（**只写 staging 文件**，不碰数据库）。
pub async fn update_candidate_tags(
    _admin: AdminUser,
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
    Json(body): Json<serde_json::Value>,
) -> ApiResult<Json<serde_json::Value>> {
    let id = parse_id(&raw_id)?;
    let candidate = load(&state, id).await?;
    if candidate.status != CandidateStatus::Review {
        return Err(ApiError::bad_request("这条候选已经处理过了"));
    }
    let path = PathBuf::from(&candidate.file_path);

    let text = |key: &str| {
        body.get(key)
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let split = |raw: Option<String>| {
        raw.map(|s| {
            s.split(" / ")
                .map(|p| p.trim().to_string())
                .filter(|p| !p.is_empty())
                .collect::<Vec<_>>()
        })
    };
    let fields = WritableFields {
        title: text("title"),
        artists: split(text("artist")),
        albums: split(text("album")),
        album_artist: text("album_artist"),
        track: body.get("track").and_then(serde_json::Value::as_i64),
        track_total: None,
        disc: body.get("disc").and_then(serde_json::Value::as_i64),
        disc_total: None,
        year: text("year"),
        genres: split(text("genre")),
        composers: None,
        comment: None,
        lyrics: None,
        lyrics_timed: None,
        unset: Vec::new(),
        unset_cover: false,
        replace_cover: None,
    };
    let meta = crate::tag::write::intent::merge_fields(fields);

    tokio::task::spawn_blocking(move || crate::tag::write::write_tags(&path, &meta))
        .await
        .map_err(|e| ApiError::internal(format!("写标签任务失败：{e}")))?
        .map_err(|e| ApiError::bad_request(format!("写标签失败：{e}")))?;

    // 回读一遍，前端直接刷新显示
    let path = PathBuf::from(&candidate.file_path);
    let meta = tokio::task::spawn_blocking(move || crate::tag::read::read_tags(&path))
        .await
        .map_err(|e| ApiError::internal(format!("读标签任务失败：{e}")))?
        .ok();
    let tags = meta.as_ref().map(tags_json).unwrap_or(serde_json::Value::Null);
    Ok(Json(json!({ "ok": true, "tags": tags })))
}

#[cfg(test)]
mod recovery_tests {
    use super::find_existing_dest;
    use std::fs;

    /// 半成品自愈要靠它找回「上次已经搬进曲库的那份文件」。
    #[test]
    fn finds_plain_then_suffixed_dest() {
        let dir = std::env::temp_dir().join(format!("mr-approve-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let name = "遥远的她 - 张学友.mp3";
        assert!(find_existing_dest(&dir, name).is_none(), "目录空时不该凭空命中");

        // 旧顺序搬文件时若撞名，落的是 -2 后缀
        fs::write(dir.join("遥远的她 - 张学友-2.mp3"), b"x").unwrap();
        let hit = find_existing_dest(&dir, name).unwrap();
        assert_eq!(hit.file_name().unwrap(), "遥远的她 - 张学友-2.mp3");

        // 无后缀那份在的时候优先它
        fs::write(dir.join(name), b"x").unwrap();
        let hit2 = find_existing_dest(&dir, name).unwrap();
        assert_eq!(hit2.file_name().unwrap(), "遥远的她 - 张学友.mp3");

        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod naming_tests {
    use super::safe_path_component;

    #[test]
    fn strips_path_separators_and_dots() {
        assert_eq!(safe_path_component("../../etc"), "_.._etc");
        assert_eq!(safe_path_component("/abs/path"), "_abs_path");
        assert_eq!(safe_path_component("AC/DC"), "AC_DC");
        assert_eq!(safe_path_component("...."), "");
    }

    #[test]
    fn keeps_normal_names_and_caps_length() {
        assert_eq!(safe_path_component(" 周杰伦 "), "周杰伦");
        assert_eq!(safe_path_component("Earth, Wind & Fire"), "Earth, Wind & Fire");
        let long = "歌".repeat(200);
        assert_eq!(safe_path_component(&long).chars().count(), 80);
    }
}