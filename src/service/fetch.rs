//! 歌曲请求的**自动获取**：provider 插件下载 → staging → 刮削 → 写标签 → 待确认。
//!
//! ## 这一层的边界
//!
//! 只做「把候选准备好」，**绝不动曲库**：
//!
//!    请求（歌名/歌手/专辑，库里还没有这首歌）
//!      → provider 插件（kind=provider）按线索搜到并下载一个文件到它自己的 work_dir
//!      → 我们把它拷到 staging/{request_id}/（不在曲库根，扫描器看不见）
//!      → read_tags 拿时长/码率
//!      → 用「请求线索 + 文件时长」问刮削插件（不写库）
//!      → 把结果**写进候选文件自己的标签**（封面 / 歌词一起）
//!      → 插一条 status=review 的候选行
//!
//! 人确认（approve）时才 move 进曲库并扫描入库；拒绝就是删文件。任何一步失败都可以重来，
//! 不会在曲库里留下半张专辑。
//!
//! ## 为什么刮削用「请求线索」而不是「读文件标签」
//!
//! provider 下下来的多半是**空标签**（yt-dlp 从视频流扒的），文件里没有可信信息；
//! 请求里的歌名/歌手是用户自己填的，最准。文件这边只有一个有用信号：**时长**。
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use crate::db::models::SongRequest;
use crate::db::pool::DbPool;
use crate::db::repos::fetch_candidates::{self, CandidateStatus, FetchCandidate, NewCandidate};
use crate::db::repos::requests;
use crate::plugin::pool::{PoolConfig, WorkerPool};
use crate::plugin::protocol::{
    DownloadPrefer, DownloadRequest, FieldUpdate, PluginRequest, PluginResponse, RequestOptions,
    SongRef, TagValue,
};
use crate::server::fetch_progress::FetchStage;
use crate::service::scrape::{BatchRunner, ScrapePlugin, ScrapedHit};
use crate::tag::read::read_tags;
use crate::tag::write::intent::{merge_fields, WritableFields};
use crate::tag::write::write_tags;

/// 下载 / 刮削流程的失败原因。全部转成中文，直接写进候选行的 error。
#[derive(Debug)]
pub enum FetchError {
    /// 一个 provider 插件都没装
    NoProviders,
    RequestNotFound { id: i64 },
    /// 所有 provider 都没给出可用的文件
    NoFile(String),
    Io(String),
    Db(String),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FetchError::NoProviders => write!(
                f,
                "未配置下载（provider）插件，无法自动获取 —— 把 kind=provider 的插件放进插件目录即可"
            ),
            FetchError::RequestNotFound { id } => write!(f, "点歌请求 {id} 不存在"),
            FetchError::NoFile(reason) => write!(f, "没有下载到可用文件：{reason}"),
            FetchError::Io(reason) => write!(f, "{reason}"),
            FetchError::Db(reason) => write!(f, "数据库错误：{reason}"),
        }
    }
}

/// 一个 provider 插件槽位（池 + 名字）。
///
/// 刻意和 ScrapeService 的槽位分开：刮削的冷却 / 熔断不该被下载拖累，反之亦然。
pub struct ProviderSlot {
    pub name: String,
    pub pool: WorkerPool,
}

/// 自动获取服务。
pub struct FetchService {
    db: Arc<DbPool>,
    providers: Vec<ProviderSlot>,
    scrape: Arc<BatchRunner>,
    /// staging 根目录（<data>/staging）：**不属于曲库**，扫描器看不到
    staging_root: PathBuf,
    task_timeout: Duration,
    seq: AtomicU64,
    /// 进度回调（stage, detail）。由路由层传进来推到 FetchTracker；
    /// 服务层**不依赖** HTTP 那套类型，测试里传个空闭包即可。
    reporter: Box<dyn Fn(crate::server::fetch_progress::FetchStage, Option<String>) + Send + Sync>,
}

impl FetchService {
    pub fn new(
        db: Arc<DbPool>,
        providers: Vec<ScrapePlugin>,
        scrape: Arc<BatchRunner>,
        staging_root: PathBuf,
        task_timeout: Duration,
        reporter: Box<
            dyn Fn(crate::server::fetch_progress::FetchStage, Option<String>) + Send + Sync,
        >,
    ) -> FetchService {
        let slots = providers
            .into_iter()
            .map(|entry| {
                let pool_cfg = PoolConfig::for_meta(&entry.meta);
                ProviderSlot {
                    name: entry.meta.name.clone(),
                    pool: WorkerPool::new(entry.meta, entry.sandbox, entry.work_root, pool_cfg),
                }
            })
            .collect();
        FetchService {
            db,
            providers: slots,
            scrape,
            staging_root,
            task_timeout,
            seq: AtomicU64::new(0),
            reporter,
        }
    }

    pub fn has_providers(&self) -> bool {
        !self.providers.is_empty()
    }

    /// 跑一次自动获取，成功时返回**待确认**的候选。
    pub fn fetch(&self, request_id: i64) -> Result<FetchCandidate, FetchError> {
        if self.providers.is_empty() {
            return Err(FetchError::NoProviders);
        }
        let request = {
            let conn = self.db.acquire().map_err(|e| FetchError::Db(e.to_string()))?;
            requests::get(&conn, request_id)
                .map_err(|e| FetchError::Db(e.to_string()))?
                .ok_or(FetchError::RequestNotFound { id: request_id })?
        };

        // staging/{request_id}/：同一请求的多次尝试互不覆盖
        let staging = self.staging_root.join(request_id.to_string());
        std::fs::create_dir_all(&staging)
            .map_err(|e| FetchError::Io(format!("建 staging 目录失败：{e}")))?;

        (self.reporter)(FetchStage::Downloading, None);
        let (provider, staged, source_url) = self.download(&request, &staging)?;
        (self.reporter)(FetchStage::Scraping, Some(provider.clone()));

        // ① 文件本身能读出什么 —— 这是我们唯一的「文件侧线索」。
        let meta = read_tags(&staged)
            .map_err(|e| FetchError::NoFile(format!("下载到的文件读不出标签：{e}")))?;
        let duration_ms = meta.duration_ms;
        let bitrate_bps = meta.bitrate_bps.map(|v| v as i64);
        let file_size = std::fs::metadata(&staged).ok().map(|m| m.len() as i64);

        // ② 用请求线索 + 文件时长问刮削插件（**不写库**）。
        let hint = SongRef {
            file_path: None,
            title: Some(request.title.clone()),
            artist: request.artist.clone(),
            album: request.album.clone(),
            duration_ms: Some(duration_ms),
            audio_hash: None,
            fingerprint: None,
        };
        // 只接受「歌手对得上」的刮削结果；挑不到就当没刮到（下面就只写请求里的标题/歌手）。
        let mut hit = self
            .scrape
            .service()
            .best_hit_where(&hint, &|h| matches_request(&request, h));


        // ③ 结果写进候选文件自己的标签。
        //
        //    命中已经在 best_hit_where 里按「歌手对得上」筛过；这里只剩「一条都没筛出来」
        //    的情况 —— 那就用请求里的标题/歌手，其余字段清空（yt-dlp 会把视频标题 /
        //    UP 主名嵌进 ID3，不清就是脏数据）。
        let mut tag_error: Option<String> = None;
        // 一条都没刮到时，**必须把文件里原有的标签洗掉**：yt-dlp 会把视频标题 /
        // UP 主名嵌进 ID3，于是文件里躺着「稻香(治愈版) / 周杰伦. / 别人的专辑」。
        // 那是视频元数据，不是歌曲元数据，直接入库就是脏数据。
        if hit.is_none() {
            tag_error = Some("没有刮到匹配信息：标题/歌手取自请求，其它字段已清空".to_string());
            hit = Some(ScrapedHit {
                plugin: String::new(),
                confidence: 0.0,
                source: None,
                tags: crate::plugin::protocol::Tags {
                    title: TagValue::Text(request.title.clone()),
                    artist: TagValue::Text(request.artist.clone().unwrap_or_default()),
                    ..Default::default()
                },
                lyrics: FieldUpdate::Absent,
                cover_pictures: None,
            });
        }
        // 时长兜底：< 60 秒基本是片段 / 试听 / 短剪（实测 33 秒的现场片段被当成整首）。
        // 不阻断流程（人可能真的就要这一段），但必须写在卡片上说清楚。
        if duration_ms > 0 && duration_ms < 60_000 {
            let warn = format!(
                "下载到的文件只有 {} 秒，可能是片段/试听，请试听确认",
                (duration_ms as f64 / 1000.0).round() as i64
            );
            tag_error = Some(match tag_error {
                Some(prev) => format!("{prev}；{warn}"),
                None => warn,
            });
        }
        (self.reporter)(FetchStage::WritingTags, None);
        if let Some(hit) = &hit {
            if let Err(e) = write_hit_tags(&staged, hit) {
                let msg = format!("写标签失败：{e}");
                tag_error = Some(match tag_error {
                    Some(prev) => format!("{prev}；{msg}"),
                    None => msg,
                });
            }
        }

        // ④ 回读：预览看到的就是文件里的真实内容。
        let after = read_tags(&staged).ok();
        let title = after
            .as_ref()
            .and_then(|m| m.title.clone())
            .or_else(|| Some(request.title.clone()));
        let artist = after
            .as_ref()
            .map(|m| m.artists.join(" / "))
            .filter(|s| !s.is_empty())
            .or_else(|| request.artist.clone());
        let album = after
            .as_ref()
            .and_then(|m| m.albums.first().cloned())
            .or_else(|| request.album.clone());
        // 格式从扩展名来（AudioMetadata 没有 format 字段）
        let format = staged
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase());

        let score: f64 = hit.as_ref().map(|h| (0.5_f64 + h.confidence * 0.5).min(1.0)).unwrap_or(0.0);

        let conn = self.db.acquire().map_err(|e| FetchError::Db(e.to_string()))?;

        supersede_old_review(&conn, request_id);

        let id = fetch_candidates::insert(
            &conn,
            &NewCandidate {
                request_id,
                provider: &provider,
                source_url: source_url.as_deref(),
                title: title.as_deref(),
                artist: artist.as_deref(),
                album: album.as_deref(),
                duration_ms: Some(duration_ms),
                bitrate_bps,
                format: format.as_deref(),
                file_size,
                file_path: &staged.to_string_lossy(),
                score,
                status: CandidateStatus::Review,
                error: tag_error.as_deref(),
            },
        )
        .map_err(|e| FetchError::Db(e.to_string()))?;
        fetch_candidates::get(&conn, id)
            .map_err(|e| FetchError::Db(e.to_string()))?
            .ok_or(FetchError::Db("候选刚插入却读不到".to_string()))
    }

    /// 这条请求下所有「被人不要过」的音源 URL（去重、去掉空值）。
    ///
    /// 取的是 **rejected** 状态的行：点「不要这条」落的就是这个状态。
    fn rejected_sources(&self, request_id: i64) -> Vec<String> {
        let Ok(conn) = self.db.acquire() else {
            return Vec::new();
        };
        let Ok(rows) = fetch_candidates::list_for_request(&conn, request_id) else {
            return Vec::new();
        };
        let mut out: Vec<String> = Vec::new();
        for c in rows {
            if c.status == CandidateStatus::Rejected {
                if let Some(url) = c.source_url.filter(|u| !u.trim().is_empty()) {
                    if !out.contains(&url) {
                        out.push(url);
                    }
                }
            }
        }
        out
    }
    /// 依次试 provider 插件，把第一个成功的文件**拷进 staging**（不留在插件目录）。
    fn download(
        &self,
        request: &SongRequest,
        staging: &Path,
    ) -> Result<(String, PathBuf, Option<String>), FetchError> {
        // 这条请求下**被人否决过**的音源：传给 provider 让它跳过。
        // 不传的话，人点完「不要这条」再搜一次，永远下回同一个错版本。
        let excluded = self.rejected_sources(request.id);
        let mut reasons: Vec<String> = Vec::new();
        for slot in &self.providers {
            // 插件名进进度里：一次搜索下载要 30~60 秒，至少要让人知道是哪个源在跑。
            (self.reporter)(
                FetchStage::Downloading,
                Some(slot.name.clone()),
            );
            let mut guard = match slot.pool.acquire(self.task_timeout) {
                Ok(g) => g,
                Err(e) => {
                    reasons.push(format!("{}: 借 worker 失败（{e}）", slot.name));
                    continue;
                }
            };
            let id = format!("req{}-{}", request.id, self.seq.fetch_add(1, Ordering::Relaxed));
            let req = PluginRequest::Download(DownloadRequest {
                id: id.clone(),
                song: SongRef {
                    file_path: None,
                    title: Some(request.title.clone()),
                    artist: request.artist.clone(),
                    album: request.album.clone(),
                    duration_ms: None,
                    audio_hash: None,
                    fingerprint: None,
                },
                target_dir: guard.work_dir().to_string_lossy().into_owned(),
                prefer: DownloadPrefer::default(),
                options: RequestOptions {
                    timeout_ms: Some(self.task_timeout.as_millis() as u64),
                    exclude_urls: excluded.clone(),
                },
            });
            let response = match guard.call(&req) {
                Ok(r) => r,
                Err(e) => {
                    reasons.push(format!("{}: {e}", slot.name));
                    continue;
                }
            };
            match response {
                PluginResponse::DownloadOk(ok) => {
                    // 插件只许往自己的 work_dir 里写，返回相对路径 —— 校验后再拷。
                    let rel = Path::new(&ok.file_path);
                    if rel.is_absolute()
                        || rel
                            .components()
                            .any(|c| matches!(c, std::path::Component::ParentDir))
                    {
                        reasons.push(format!("{}: 返回的路径不是 work_dir 内的相对路径", slot.name));
                        continue;
                    }
                    let src = guard.work_dir().join(rel);
                    let name = src
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| "download".to_string());
                    // 文件名必须**唯一**：`req4-0-xxx.mp3` 这种在进程重启后 seq 会重来，
                    // 两次下载落到同一路径，作废旧候选时顺手把新文件也删了（实测整链挂在这）。
                    let stamp = crate::db::now_unix_ms();
                    let dest = staging.join(format!("{}-{}", stamp, name));
                    // guard 还活着的时候拷走：它析构会删掉 work_dir。
                    if let Err(e) = std::fs::copy(&src, &dest) {
                        reasons.push(format!("{}: 拷贝下载文件失败（{e}）", slot.name));
                        continue;
                    }
                    return Ok((slot.name.clone(), dest, ok.source_url.clone()));
                }
                PluginResponse::Error(err) => {
                    reasons.push(format!(
                        "{}: {}（{}）",
                        slot.name,
                        err.error.message,
                        err.error.code.as_str()
                    ));
                }
                other => reasons.push(format!(
                    "{}: 响应类型不对（{}）",
                    slot.name,
                    other.action().as_str()
                )),
            }
        }
        Err(FetchError::NoFile(if reasons.is_empty() {
            "没有 provider 插件响应".to_string()
        } else {
            reasons.join("；")
        }))
    }
}

/// 把一条刮削结果写进候选文件的标签。
fn write_hit_tags(path: &Path, hit: &ScrapedHit) -> Result<(), String> {
    let tags = &hit.tags;
    let text = |v: &TagValue| match v {
        TagValue::Text(s) => Some(s.clone()),
        _ => None,
    };
    let fields = WritableFields {
        title: text(&tags.title),
        artists: text(&tags.artist).map(|s| split_slash(&s)),
        albums: text(&tags.album).map(|s| vec![s]),
        // 专辑歌手：只有一个歌手时直接用它（绝大多数专辑就是这样），多歌手不猜。
        album_artist: text(&tags.artist).filter(|a| !a.contains('/') && !a.contains('&')),
        track: match tags.track {
            TagValue::Number(n) => Some(n),
            _ => None,
        },
        track_total: None,
        disc: None,
        disc_total: None,
        year: text(&tags.year),
        genres: text(&tags.genre).map(|s| split_slash(&s)),
        composers: None,
        comment: None,
        // 插件回的歌词**可能是 LRC**（netease / qq 直接给带时间轴的）。
        // 以前一律塞进纯文本字段，播放页就永远滚动不起来 —— 入库前这里就该分好。
        lyrics: match &hit.lyrics {
            FieldUpdate::Set(s) if !crate::service::scrape::has_lrc_timestamps(s) => Some(s.clone()),
            _ => None,
        },
        lyrics_timed: match &hit.lyrics {
            FieldUpdate::Set(s) if crate::service::scrape::has_lrc_timestamps(s) => Some(s.clone()),
            _ => None,
        },
        // 候选文件 = **我们决定的内容**：刮削没给的字段一律显式清空。
        // 不清的话，yt-dlp 嵌进去的视频元数据（UP 主名、视频标题当专辑……）会留在文件里，
        // 入库后就成了脏数据。
        unset: {
            let mut keys: Vec<String> = Vec::new();
            if text(&tags.album).is_none() { keys.push("album".into()); }
            if text(&tags.year).is_none() { keys.push("year".into()); }
            if text(&tags.genre).is_none() { keys.push("genre".into()); }
            if !matches!(tags.track, TagValue::Number(_)) { keys.push("track".into()); }
            if !matches!(&hit.lyrics, FieldUpdate::Set(_)) {
                keys.push("lyrics".into());
                keys.push("lyrics-timed".into());
            }
            keys
        },
        unset_cover: false,
        replace_cover: hit.cover_pictures.as_ref().and_then(|pics| pics.first().cloned()),
    };
    let meta = merge_fields(fields);
    write_tags(path, &meta).map_err(|e| e.to_string())
}

/// 库里的多值串按 「 / 」 拆（与扫描入库口径一致）。
fn split_slash(raw: &str) -> Vec<String> {
    raw.split(" / ")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations;
    use crate::db::pool::DbPool;
    use crate::plugin::registry;
    use crate::config::ScrapeConfig;
    use crate::service::scrape::{BatchRunner, ScrapeService};
    use crate::watcher::SelfWriteRegistry;
    use std::collections::HashMap;

    /// 起一套「只有 mock provider 插件」的环境，跑一次自动获取。
    #[test]
    fn fetch_downloads_into_staging_and_stops_at_review() {
        let (pool, _temp) = DbPool::open_temp("fetch-e2e").expect("临时库");
        {
            let mut conn = pool.acquire().expect("借连接");
            migrations::apply(&mut conn).expect("迁移");
            conn.execute(
                "INSERT INTO users (username, password_hash, role, created_at) VALUES ('u','h','admin',1)",
                [],
            )
            .expect("用户");
            conn.execute(
                "INSERT INTO song_requests (user_id, title, artist, dedup_key, status, created_at, updated_at) VALUES (1, '七里香', '周杰伦', 'k', 'pending', 1, 1)",
                [],
            )
            .expect("请求");
        }
        let pool = Arc::new(pool);

        // 插件目录：直接指到仓库里的 examples（mock-provider.js 在那里）
        let plugin_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("plugins/examples");
        let work_root = std::env::temp_dir().join(format!("fetch-work-{}", std::process::id()));
        let reg = registry::PluginRegistry::load(
            &plugin_dir,
            crate::plugin::sandbox::SandboxConfig::default(),
            work_root.clone(),
            &[],
        );
        assert_eq!(reg.providers().len(), 1, "mock-provider 应当被识别成 provider");

        let scrape = Arc::new(BatchRunner::new(Arc::new(ScrapeService::new(
            Arc::clone(&pool),
            Vec::new(),
            ScrapeConfig {
                after_scan: false,
                concurrency: 1,
                batch_size: 1,
                task_timeout_sec: 10,
                max_retry: 0,
                request_delay_ms: 0,
                rate_limit_cooldown_sec: 1,
                pool_idle_timeout_sec: 10,
                per_plugin_max: HashMap::new(),
            },
            Arc::new(SelfWriteRegistry::default()),
        ))));

        let staging = std::env::temp_dir().join(format!("fetch-staging-{}", std::process::id()));
        let service = FetchService::new(
            Arc::clone(&pool),
            reg.providers().to_vec(),
            scrape,
            staging.clone(),
            Duration::from_secs(15),
            Box::new(|_, _| {}), // 测试不关心进度
        );

        let candidate = service.fetch(1).expect("自动获取应当成功");
        assert_eq!(candidate.status, CandidateStatus::Review, "必须停在待确认");
        assert_eq!(candidate.provider, "mock-provider");
        assert_eq!(candidate.title.as_deref(), Some("七里香"), "刮削没结果时用请求里的歌名");
        assert!(Path::new(&candidate.file_path).exists(), "文件应当在 staging 里");
        assert!(
            candidate.file_path.contains("staging"),
            "候选文件必须落在 staging，不能进曲库：{}",
            candidate.file_path
        );

        // 曲库表里不能有这首歌（approve 之前一个字节都不动）
        let conn = pool.acquire().expect("借连接");
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM songs", [], |r| r.get(0))
            .expect("计数");
        assert_eq!(count, 0, "review 阶段不许入库");
    }
}

/// 标签里取文本（缺省/清空都当没有）。
fn tag_text(v: &TagValue) -> Option<String> {
    match v {
        TagValue::Text(s) if !s.trim().is_empty() => Some(s.clone()),
        _ => None,
    }
}

/// 归一化：小写、去掉空白与常见标点/括号，便于「同一首歌」的比较。
fn norm(raw: &str) -> String {
    raw.chars()
        .filter(|c| {
            !c.is_whitespace()
                && !"，。、,.;:!?！？·-—_()（）[]【】.’'".contains(*c)
        })
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// 把多歌手串拆开（`/`、`&`、`,` 都算分隔符），逐个归一化。
fn artist_parts(raw: &str) -> Vec<String> {
    raw.split(['/', '&', ',', '，', '、'])
        .map(norm)
        .filter(|p| !p.is_empty())
        .collect()
}

/// 刮削结果是不是**这首歌**。
///
/// 标题：任一方向包含即可（「七里香」vs「七里香 (Live)」算同一首）。
/// 歌手：**刮到的每一位都必须能在请求里找到**。这比「有一位对上就行」严格，
/// 是因为实测踩过：搜「稻香 / 周杰伦」，netease 回了一条翻唱专辑，
/// 歌手是「周杰伦. / 街道办GDC/欧阳耀莹.」—— 第一位正好对上，宽松判定就放过去了，
/// 结果标题变成「稻香(治愈版)」、专辑挂到《终究意难平》。
///
/// 代价：真有合唱版的歌会被拒（只写标题/歌手），人去确认页再补 —— 宁可少写，不可写脏。
fn matches_request(request: &SongRequest, hit: &ScrapedHit) -> bool {
    let want_title = norm(&request.title);
    let got_title = norm(&tag_text(&hit.tags.title).unwrap_or_default());
    if !want_title.is_empty() && !got_title.is_empty() {
        if !got_title.contains(&want_title) && !want_title.contains(&got_title) {
            return false;
        }
    }
    let want_parts = request
        .artist
        .as_deref()
        .map(artist_parts)
        .unwrap_or_default();
    if !want_parts.is_empty() {
        let got_parts = tag_text(&hit.tags.artist)
            .map(|s| artist_parts(&s))
            .unwrap_or_default();
        for got in &got_parts {
            let known = want_parts
                .iter()
                .any(|w| w == got || got.contains(w.as_str()) || w.contains(got.as_str()));
            if !known {
                return false;
            }
        }
    }
    true
}

#[cfg(test)]
mod match_tests {
    use super::*;
    use crate::db::models::SongRequest;
    use crate::plugin::protocol::Tags;
    use crate::service::scrape::ScrapedHit;

    fn request(title: &str, artist: Option<&str>) -> SongRequest {
        SongRequest {
            id: 1,
            user_id: 1,
            title: title.to_string(),
            artist: artist.map(str::to_string),
            album: None,
            note: None,
            dedup_key: String::new(),
            status: crate::db::models::RequestStatus::Pending,
            reject_reason: None,
            song_id: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    fn hit(title: &str, artist: &str) -> ScrapedHit {
        ScrapedHit {
            plugin: "test".to_string(),
            confidence: 0.9,
            source: None,
            tags: Tags {
                title: TagValue::Text(title.to_string()),
                artist: TagValue::Text(artist.to_string()),
                ..Default::default()
            },
            lyrics: FieldUpdate::Absent,
            cover_pictures: None,
        }
    }

    #[test]
    fn same_song_matches_even_with_suffix() {
        assert!(matches_request(&request("七里香", Some("周杰伦")), &hit("七里香 (Live)", "周杰伦")));
        // 尾点这种脏字符不算差异
        assert!(matches_request(&request("七里香", Some("周杰伦")), &hit("七里香", "周杰伦.")));
    }

    #[test]
    fn extra_artist_is_rejected_on_purpose() {
        // 代价说明：真有合唱版会被拒（只写标题/歌手，人去确认页补）。
        // 宁可少写，不可写脏 —— 宽松判定放过了「稻香(治愈版) / 街道办GDC」那种脏数据。
        assert!(!matches_request(
            &request("七里香", Some("周杰伦")),
            &hit("七里香", "周杰伦 / 杨瑞代")
        ));
    }

    #[test]
    fn different_song_or_artist_is_rejected() {
        // 实测踩过的形态：搜「稻香 / 周杰伦」，netease 回了翻唱专辑：
        // 标题「稻香(治愈版)」、歌手「周杰伦. / 街道办GDC/欧阳耀莹.」、专辑《终究意难平》
        assert!(!matches_request(&request("稻香", Some("周杰伦")), &hit("终究意难平", "街道办GDC / 欧阳耀莹")));
        assert!(!matches_request(
            &request("稻香", Some("周杰伦")),
            &hit("稻香(治愈版)", "周杰伦. / 街道办GDC/欧阳耀莹.")
        ));
    }

    #[test]
    fn missing_artist_only_checks_title() {
        assert!(matches_request(&request("稻香", None), &hit("稻香", "随便谁")));
    }
}

/// 同一请求只留**一条**待确认：新候选落库前，把旧的 review 作废并删文件。
///
/// 不这么做的话：列表里攒一堆候选，人点的那条可能文件早被搬走 / 删掉
/// （实测点了「接受」报「移动文件失败」），点开详情也分不清哪条是最新的。
fn supersede_old_review(conn: &rusqlite::Connection, request_id: i64) {
    let Ok(old) = fetch_candidates::list_for_request(conn, request_id) else {
        return;
    };
    for c in old.iter().filter(|c| c.status == CandidateStatus::Review) {
        let _ = std::fs::remove_file(&c.file_path);
        let _ = fetch_candidates::set_status(
            conn,
            c.id,
            CandidateStatus::Rejected,
            Some("已被新的一次获取取代"),
        );
    }
}

#[cfg(test)]
mod supersede_tests {
    use super::*;
    use crate::db::migrations;
    use crate::db::pool::DbPool;
    use crate::db::repos::fetch_candidates::{self, CandidateStatus, NewCandidate};

    #[test]
    fn new_fetch_invalidates_the_previous_review() {
        let (pool, _temp) = DbPool::open_temp("supersede").expect("临时库");
        let mut conn = pool.acquire().expect("借连接");
        migrations::apply(&mut conn).expect("迁移");
        conn.execute(
            "INSERT INTO users (username, password_hash, role, created_at) VALUES ('u','h','admin',1)",
            [],
        )
        .expect("用户");
        conn.execute(
            "INSERT INTO song_requests (user_id, title, artist, dedup_key, status, created_at, updated_at) VALUES (1, '稻香', '周杰伦', 'k', 'pending', 1, 1)",
            [],
        )
        .expect("请求");

        // 造一个真的 staging 文件，好验证「旧候选的文件被删掉」
        let dir = std::env::temp_dir().join(format!("supersede-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("建目录");
        let old_file = dir.join("old.mp3");
        std::fs::write(&old_file, b"old").expect("写旧文件");

        let insert = |path: &str| {
            fetch_candidates::insert(
                &conn,
                &NewCandidate {
                    request_id: 1,
                    provider: "test",
                    source_url: None,
                    title: Some("稻香"),
                    artist: Some("周杰伦"),
                    album: None,
                    duration_ms: Some(1000),
                    bitrate_bps: None,
                    format: Some("mp3"),
                    file_size: Some(3),
                    file_path: path,
                    score: 1.0,
                    status: CandidateStatus::Review,
                    error: None,
                },
            )
            .expect("插候选")
        };
        let old_id = insert(&old_file.to_string_lossy());

        // 真实顺序：**先**作废旧候选，**再**落新候选
        supersede_old_review(&conn, 1);
        let _new_id = insert("/tmp/new.mp3");

        let rows = fetch_candidates::list_for_request(&conn, 1).expect("列表");
        assert_eq!(rows.len(), 2, "作废是改状态，不是删行");
        let old = rows.iter().find(|r| r.id == old_id).expect("旧候选");
        assert_eq!(old.status, CandidateStatus::Rejected);
        assert_eq!(old.error.as_deref(), Some("已被新的一次获取取代"));
        assert!(!old_file.exists(), "旧候选的文件必须删掉");
        // 新候选不受影响
        assert!(rows.iter().any(|r| r.status == CandidateStatus::Review));
    }
}
