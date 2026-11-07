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
}

impl FetchService {
    pub fn new(
        db: Arc<DbPool>,
        providers: Vec<ScrapePlugin>,
        scrape: Arc<BatchRunner>,
        staging_root: PathBuf,
        task_timeout: Duration,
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

        let (provider, staged) = self.download(&request, &staging)?;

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
        let hit = self.scrape.service().best_hit(&hint);

        // ③ 结果写进候选文件自己的标签。写失败不阻断 —— 人还能试听、能入库，
        //    只是标签得入库后再刮一次（原因记在候选行的 error 里）。
        let mut tag_error: Option<String> = None;
        if let Some(hit) = &hit {
            if let Err(e) = write_hit_tags(&staged, hit) {
                tag_error = Some(format!("写标签失败：{e}"));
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
        let id = fetch_candidates::insert(
            &conn,
            &NewCandidate {
                request_id,
                provider: &provider,
                source_url: None,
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

    /// 依次试 provider 插件，把第一个成功的文件**拷进 staging**（不留在插件目录）。
    fn download(&self, request: &SongRequest, staging: &Path) -> Result<(String, PathBuf), FetchError> {
        let mut reasons: Vec<String> = Vec::new();
        for slot in &self.providers {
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
                    let dest = staging.join(format!("{}-{}", id, name));
                    // guard 还活着的时候拷走：它析构会删掉 work_dir。
                    if let Err(e) = std::fs::copy(&src, &dest) {
                        reasons.push(format!("{}: 拷贝下载文件失败（{e}）", slot.name));
                        continue;
                    }
                    return Ok((slot.name.clone(), dest));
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
        album_artist: None,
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
        lyrics: match &hit.lyrics {
            FieldUpdate::Set(s) => Some(s.clone()),
            _ => None,
        },
        lyrics_timed: None,
        unset: Vec::new(),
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
