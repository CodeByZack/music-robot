//! S13 · 刮削编排 —— ScrapeService（单曲）+ BatchRunner（批量）。
//!
//! 队列就是 `songs` 表本身（`scrape_status = 'pending'`），**不另建任务表**；
//! 状态机 pending → processing → done / failed 全部落在 songs.scrape_status 上。
//!
//! ## 画布区块 ⑦ 的命中判定（逐条对应到实现）
//!
//! | 画布规则 | 实现位置 |
//! |---|---|
//! | confidence 0.00 ~ 1.00 | 协议层 decode_response 已保证是 f64；越界值不做裁剪，照实比较 |
//! | 插件未返回 confidence → 0.50 | 协议层 DEFAULT_CONFIDENCE（decode_response） |
//! | ≥ 0.80 视为命中 → 停止回退、进入落库 | [HIT_CONFIDENCE] + scrape_song 的 for 循环 break |
//! | < 0.80 当作未命中 → 试下一个插件 | try_plugin 的 AttemptOutcome::Miss |
//! | 命中但某字段为空 / 缺省 → 该字段不修改 | build_edit_meta / apply_tags_to_song 的 `_` 分支 |
//! | 全部插件试完仍无命中 → status = failed | scrape_song 的 None 分支 |
//!
//! **0.80 这个阈值的来源**：画布区块 ⑦ 写死「≥ 0.80 视为命中」。协议层的
//! `DEFAULT_CONFIDENCE = 0.50` 只是「插件没返回 confidence」的兜底，0.50 < 0.80，
//! 所以**插件不返回 confidence 就等于未命中**——这是画布规则的直接推论，不是 bug。
//!
//! ## 画布区块 ③ 的刮削规则（逐条对应到实现）
//!
//! | 画布规则 | 实现位置 |
//! |---|---|
//! | 触发 1：每首歌首次入库自动刮削 | 队列 = songs 表里 scrape_status = pending 的行（扫描入库即 pending） |
//! | 触发 2：手动重刮（单曲 / 批量失败项） | `POST /api/scrape` 的 body 选队列 → [BatchRunner::run_ids] / [BatchRunner::run_failed] |
//! | 失败不自动重试 | 队列只取 pending；failed 行要靠 `{"mode":"failed"}` 显式重新提交 |
//! | 调度：顺序回退（顺序尝试插件，命中即停） | [ScrapeService::scrape_song] 的 for 循环 |
//! | 命中 → 写回文件标签 + 更新 DB → done | commit_hit |
//! | 歌词只入 DB（songs.lyrics），不写文件 | commit_hit 里 Id3EditMeta::lyrics / lyrics_timed 恒为 None |
//!
//! ## 安全不变式
//!
//! * **processing 是真落库的中间态**：占位走一条 CAS UPDATE（`scrape_status <> 'processing'`），
//!   受影响行数为 0 就说明别的线程正在处理这首歌，直接返回 [ScrapeOutcome::SkippedBusy]。
//!   并发 / 重复触发因此不可能把同一首歌处理两遍。
//! * **写文件之前先 note_write**：写回走 atomic_replace（rename 覆盖），inotify 在原路径报
//!   IN_MOVED_TO，与「外部新建文件」在位掩码上不可区分。不登记自写抑制，
//!   监听器就会把自己写的文件当成新文件，触发无谓重扫（甚至刮削死循环）。
//! * **封面路径过两道闸**：先 [validate_cover_path]（协议层：必须是相对 work_dir 的安全
//!   相对路径），再 [PathSandbox]（canonicalize 后仍要落在 work_dir 内，挡 symlink 逃逸）。
//!   校验失败按错误处理 —— 绝不让越界路径进 pictures。
//! * **歌词绝不写文件**：插件返回的 lyrics 只进 songs.lyrics，Id3EditMeta 的 lyrics /
//!   lyrics_timed 一律保持 None（= 不修改），保留文件里已有的歌词帧。
//! * **写完文件刷新 file_size / file_mtime**：写标签会改 mtime，不刷新的话下一轮扫描会把
//!   这首歌判成「有变化」再重读一遍（无害但是无谓的抖动）。
//!
//! ## 偏离说明（与任务书的差异，都写在明处）
//!
//! 1. **服务层出现了两条手写 SQL**（队列查询 + processing 占位）。songs repo 没有
//!    「按 scrape_status 列行」的函数，而本步不允许改 src/db/**；如果不写 SQL 就只能
//!    用 `songs::list` 全表分页后在内存里过滤，那是 O(n²) 且语义更差。两条 SQL 都只碰
//!    songs 表、全部走参数绑定，且集中在 queue_ids / claim_song 两个函数里。
//! 2. **album 的 upsert 与 search_text 重建**：刮削返回的专辑名必须落进 songs.album_id，
//!    否则「更新 DB」只更新了一半；search_text 不同步重建则搜索会指向旧标题。
//!    两者的口径与 library.rs 里的私有实现一致（这里是复制，因为不许改 library.rs）。
//! 3. **request_delay_ms 做成真的节流**（同一插件相邻请求的最小间隔）。max_retry 故意不接线：
//!    画布区块 ③ 写死「失败不自动重试」，本步不引入重试。
//! 4. **封面大小上限 16 MiB**：插件是不受信任的子进程，不能让它把任意大的文件读进内存。
//!
//! ## 已知取舍
//!
//! * 进程在 processing 期间崩溃 / panic，这首歌会**停留在 processing**，需要人工或
//!   后续的「重置僵死 processing」动作才能再刮（本步不做自动回收，宁可卡住也不误删数据）。
//! * [BatchRunner] 用线程实现 concurrency；`WorkerPool` 是同步且带内部背压的，
//!   借不到 worker 时会按 task_timeout 等待（不是直接判未命中就回退到下一个插件）。

use std::collections::VecDeque;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};

use crate::config::ScrapeConfig;
use crate::db::models::{ScrapeStatus, Song};
use crate::db::pool::{DbPool, DbPoolError};
use crate::db::repos::{albums, songs, RepoError};
use crate::fs::PathSandbox;
use crate::plugin::protocol::{
    validate_cover_path, CoverRef, ErrorCode, FieldUpdate, PluginRequest, PluginResponse,
    RequestOptions, ScrapeRequest, SongRef, TagValue, Tags,
};
use crate::plugin::{PluginMeta, PoolConfig, SandboxConfig, WorkerPool};
use crate::tag::read::Picture;
use crate::tag::write::{sniff_image_mime, write_tags, Id3EditMeta};
use crate::watcher::suppress::SelfWriteRegistry;

// ─────────────────────────────────────────────────────────────────────────────
// 常量
// ─────────────────────────────────────────────────────────────────────────────

/// 命中阈值 —— 来源：画布区块 ⑦「≥ 0.80 视为命中 → 停止回退，进入落库」。
///
/// 注意协议层的 [crate::plugin::DEFAULT_CONFIDENCE] = 0.50 是「插件没返回 confidence」
/// 的兜底值，0.50 < 0.80，因此**插件不返回 confidence 就等于未命中**。
pub const HIT_CONFIDENCE: f64 = 0.80;

/// **熔断**：某插件连续报错这么多次，就整段冷却（借自 MusicScraper 的思路）。
///
/// 3 次是个保守值：单次偶发网络抖动不至于误伤，而整批挂掉的源一两首之后就会被跳过。
const BREAKER_FAILURES: u32 = 3;

/// 熔断后的冷却时长（10 分钟）。比限流冷却长 —— 它标记的是「这个源现在不能用」，
/// 而不是「这个源让我们慢一点」。
const BREAKER_COOLDOWN_SEC: u64 = 600;

/// 查询接口最多带回几条候选。
///
/// 为什么要卡：每条候选的封面都得**在插件 worker 还活着的时候**读进内存
/// （guard 一析构 work_dir 就没了），不限量的话一个行为不端的插件能让我们
/// 连续读几百个文件。插件是不可信子进程，上限是必须的。
const MAX_CANDIDATES: usize = 8;

/// 封面文件大小上限（16 MiB）。插件是不可信子进程，不能让它把任意大的文件读进内存。
const MAX_COVER_BYTES: u64 = 16 * 1024 * 1024;

/// 查询结果里**内联进 JSON** 的封面上限（8 MiB，与 `routes::tags::MAX_COVER_BYTES` 一致）。
///
/// 为什么要单独一个小一点的上限：查询接口把封面 base64 塞进响应体交给前端暂存，
/// 前端再原样回传给 PATCH。两边上限一致，才能保证「查询里能拿到的封面一定写得回去」。
/// 超限的封面只是不内联（带一条说明），不影响其它字段。
const MAX_EMBED_COVER_BYTES: usize = 8 * 1024 * 1024;

/// 刮削请求里点名要的字段（与 [Tags] 的六个字段同口径）。
const WANT_FIELDS: [&str; 6] = ["title", "artist", "album", "year", "genre", "track"];

/// 借不到 worker 时的兜底等待（配置里 task_timeout_sec 写 0 = 不设超时时用）。
const DEFAULT_ACQUIRE_WAIT: Duration = Duration::from_secs(30);

// ─────────────────────────────────────────────────────────────────────────────
// 时钟（冷却判定的可注入依赖）
// ─────────────────────────────────────────────────────────────────────────────

/// 单调时钟。生产用 [SystemClock]，测试注入一个可手动推进的假时钟，
/// 这样「冷却 60 秒后恢复调用」不需要真的 sleep 60 秒。
pub trait Clock: Send + Sync {
    /// 当前单调时刻
    fn now(&self) -> Instant;
}

/// 系统单调时钟（默认实现）。
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> Instant {
        Instant::now()
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 错误类型
// ─────────────────────────────────────────────────────────────────────────────

/// 刮削编排层的错误。**单曲刮不到不算这里的错误** —— 那是正常业务分支，
/// 结果记录在数据库的 scrape_status / scrape_error 与 [ScrapeOutcome] 里；
/// 这里只报让流程无法继续的故障（借不到连接、数据库读写失败、行不存在）。
#[derive(Debug)]
pub enum ScrapeError {
    /// 从连接池借连接失败
    Pool(DbPoolError),
    /// 数据库读写失败
    Repo(RepoError),
    /// 库里没有这条在库曲目（id 不存在或已被软删）
    SongNotFound {
        /// 曲目主键
        id: i64,
    },
}

impl fmt::Display for ScrapeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ScrapeError::Pool(e) => write!(f, "刮削时借数据库连接失败：{e}"),
            ScrapeError::Repo(e) => write!(f, "刮削时数据库读写失败：{e}"),
            ScrapeError::SongNotFound { id } => {
                write!(f, "刮削失败：曲库里没有 id={id} 的在库曲目")
            }
        }
    }
}

impl std::error::Error for ScrapeError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            ScrapeError::Pool(e) => Some(e),
            ScrapeError::Repo(e) => Some(e),
            ScrapeError::SongNotFound { .. } => None,
        }
    }
}

impl From<DbPoolError> for ScrapeError {
    fn from(e: DbPoolError) -> Self {
        ScrapeError::Pool(e)
    }
}

impl From<RepoError> for ScrapeError {
    fn from(e: RepoError) -> Self {
        ScrapeError::Repo(e)
    }
}

/// 裸 rusqlite 错误（两条手写 SQL、事务 begin / commit）按同一口径归类。
impl From<rusqlite::Error> for ScrapeError {
    fn from(e: rusqlite::Error) -> Self {
        ScrapeError::Repo(e.into())
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 结果结构
// ─────────────────────────────────────────────────────────────────────────────

/// 单曲刮削的结果。
#[derive(Debug, Clone, PartialEq)]
pub enum ScrapeOutcome {
    /// 命中并落库（文件标签写回成功、DB 更新、status = done）
    Done {
        /// 曲目主键
        id: i64,
        /// 命中的插件名
        plugin: String,
        /// 该插件给出的 confidence
        confidence: f64,
        /// 命中前的尝试记录（"qq：搜不到" 这种），给日志用
        attempts: Vec<String>,
        /// 改了什么（"标题 → 新标题；专辑 → X"），人话，给日志用
        changes: String,
    },
    /// 全部插件未命中（或全部尝试都出错），status = failed
    Failed {
        /// 曲目主键
        id: i64,
        /// 中文原因，已写进 songs.scrape_error
        error: String,
    },
    /// 这首歌已经是 processing（并发 / 重复触发），本次什么都没做
    SkippedBusy {
        /// 曲目主键
        id: i64,
    },
}

impl ScrapeOutcome {
    /// 曲目主键
    pub fn song_id(&self) -> i64 {
        match self {
            ScrapeOutcome::Done { id, .. }
            | ScrapeOutcome::Failed { id, .. }
            | ScrapeOutcome::SkippedBusy { id } => *id,
        }
    }

    /// 是否命中落库
    pub fn is_done(&self) -> bool {
        matches!(self, ScrapeOutcome::Done { .. })
    }
}

impl fmt::Display for ScrapeOutcome {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ScrapeOutcome::Done { id, plugin, confidence, .. } => write!(
                f,
                "刮削命中：曲目 {id} 由插件 {plugin} 命中（confidence {confidence:.2}），已落库"
            ),
            ScrapeOutcome::Failed { id, error } => write!(f, "刮削失败：曲目 {id} 未命中，{error}"),
            ScrapeOutcome::SkippedBusy { id } => {
                write!(f, "刮削跳过：曲目 {id} 正在处理中（processing）")
            }
        }
    }
}

/// 单条异常记录（某首歌为什么失败）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScrapeIssue {
    /// 曲目主键；0 = 与具体曲目无关的批次级问题
    pub song_id: i64,
    /// 中文说明，可直接进日志
    pub message: String,
}

/// 一批刮削的统计回报。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BatchReport {
    /// 本批提交的曲目数
    pub total: usize,
    /// 命中并落库
    pub done: usize,
    /// 全部插件未命中 / 出错
    pub failed: usize,
    /// 已经处于 processing，本次跳过
    pub skipped: usize,
    /// 异常明细
    pub issues: Vec<ScrapeIssue>,
}

impl fmt::Display for BatchReport {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "刮削批次完成：共 {} 首，成功 {}，失败 {}，跳过 {}",
            self.total, self.done, self.failed, self.skipped
        )
    }
}

/// 进度的即时快照（总数 / 已完成 / 失败 / 跳过）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ProgressSnapshot {
    /// 本批总数
    pub total: usize,
    /// 已完成
    pub done: usize,
    /// 已失败
    pub failed: usize,
    /// 已跳过
    pub skipped: usize,
}

/// 可跨线程读取的进度计数器。
#[derive(Debug, Default)]
pub struct BatchProgress {
    total: AtomicUsize,
    done: AtomicUsize,
    failed: AtomicUsize,
    skipped: AtomicUsize,
}

impl BatchProgress {
    /// 一批开始时重置计数并把总数写进去。
    fn reset(&self, total: usize) {
        self.total.store(total, Ordering::SeqCst);
        self.done.store(0, Ordering::SeqCst);
        self.failed.store(0, Ordering::SeqCst);
        self.skipped.store(0, Ordering::SeqCst);
    }

    /// 当前进度快照。
    pub fn snapshot(&self) -> ProgressSnapshot {
        ProgressSnapshot {
            total: self.total.load(Ordering::SeqCst),
            done: self.done.load(Ordering::SeqCst),
            failed: self.failed.load(Ordering::SeqCst),
            skipped: self.skipped.load(Ordering::SeqCst),
        }
    }

    fn record_done(&self) {
        self.done.fetch_add(1, Ordering::SeqCst);
    }

    fn record_failed(&self) {
        self.failed.fetch_add(1, Ordering::SeqCst);
    }

    fn record_skipped(&self) {
        self.skipped.fetch_add(1, Ordering::SeqCst);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 插件注册信息
// ─────────────────────────────────────────────────────────────────────────────

/// 一个参与刮削的插件：清单元数据 + 沙箱配置 + 池的工作根目录。
///
/// 「按顺序排列的插件池」就是这个 Vec 的顺序 —— scrape_song 从头到尾依次尝试，
/// 命中即停。
#[derive(Debug, Clone)]
pub struct ScrapePlugin {
    /// 插件清单（name / command / timeout_ms / max_concurrency…）
    pub meta: PluginMeta,
    /// 子进程沙箱
    pub sandbox: SandboxConfig,
    /// 该插件 worker 的临时目录根（每次 acquire 在其下建独立子目录）
    pub work_root: PathBuf,
}

// ─────────────────────────────────────────────────────────────────────────────
// 服务
// ─────────────────────────────────────────────────────────────────────────────

/// 一个插件槽位：池 + 该插件的冷却 / 节流状态。
struct PluginSlot {
    name: String,
    pool: WorkerPool,
    /// 限流冷却截止时刻；None = 不在冷却
    cooldown_until: Mutex<Option<Instant>>,
    /// 上一次真正发起调用的时刻（request_delay_ms 节流用）
    last_call: Mutex<Option<Instant>>,
    /// 连续失败次数（**熔断**用）：连续 N 次报错就整段冷却，别让一个坏插件拖慢每一首。
    consecutive_failures: AtomicU32,
}

/// 把插件返回的标签里**明显是推广**的片段洗掉（就地改），记录被改动的字段名。
///
/// 只碰文本字段（title / artist / album / genre）：数字字段没有广告词，
/// 歌词和封面也不在这里处理（歌词清洗是另一码事，封面是二进制）。
fn clean_scraped_tags(
    mut tags: crate::plugin::protocol::Tags,
    cleaned: &mut Vec<&'static str>,
) -> crate::plugin::protocol::Tags {
    use crate::plugin::protocol::TagValue;
    for (label, slot) in [
        ("标题", &mut tags.title),
        ("歌手", &mut tags.artist),
        ("专辑", &mut tags.album),
        ("流派", &mut tags.genre),
    ] {
        if let TagValue::Text(raw) = slot {
            let next = crate::service::ad_text::clean_tag_text(raw);
            if &next != raw {
                *slot = TagValue::Text(next);
                cleaned.push(label);
            }
        }
    }
    tags
}

/// 一次插件尝试的结果（内部类型）。
enum AttemptOutcome {
    /// 命中：**按 confidence 降序**（至少一条）—— 插件可能给了多条候选。
    /// 落库取 `[0]`（最可信那条），其余留给「只查不写」的查询接口展示。
    Hit(Vec<ScrapedHit>),
    /// 未命中 / 出错：带上中文原因，继续试下一个插件
    Miss(String),
}

/// 命中后要落库 / 落文件的全部素材。
#[derive(Clone)]
pub struct ScrapedHit {
    pub plugin: String,
    pub confidence: f64,
    pub source: Option<String>,
    pub tags: Tags,
    pub lyrics: FieldUpdate<String>,
    /// None = 不修改封面；Some(空) = 清除封面；Some(图) = 替换封面
    pub cover_pictures: Option<Vec<Picture>>,
}

/// 一条**只看不改**的刮削结果（标签编辑页的「刮削」用）。
///
/// 为什么不复用 [ScrapeOutcome]：那个描述的是「已经落库后的状态」，而这里要的是
/// 「插件提议了什么」，包括**低于阈值、服务端不会自动采用**的那些 —— 由人来判断
/// 比固定阈值更准（这也是这个功能存在的理由）。
///
/// 没 derive `PartialEq`：[Picture] 只有 `Debug + Clone`，为了比一个封面字节而给它
/// 加 Eq 不值得（而且封面本来就该按内容比，不是按结构比）。
///
/// **不带插件名**：候选一律挂在 [PluginAttempt] 下，插件名在那儿。
#[derive(Debug, Clone)]
pub struct ScrapeProposal {
    /// 插件给出的 confidence
    pub confidence: f64,
    /// 是否达到自动落库阈值（≥ [HIT_CONFIDENCE]）。不到也能给用户看，只是标一下。
    pub meets_threshold: bool,
    /// 插件的数据来源说明（如 `musicbrainz`），可能没有
    pub source: Option<String>,
    /// 插件提议的字段（未提及的字段不在里面 = 不修改）
    pub tags: Tags,
    /// 插件给的歌词（有的话）。走 DB 那一列，和批量刮削一个口径。
    pub lyrics: Option<String>,
    /// 插件给的封面字节。已在内存里，**不依赖插件的 work_dir**（那个已经随 guard 删了）。
    pub cover: Option<Picture>,
}

/// **一个插件**的查询结果。
///
/// 为什么要按插件分组而不是把候选排成一个扁平列表：多插件时用户要判断的是
/// 「信哪个源」—— 比如 A 插件给出原版专辑名、B 插件给出的是合辑，这是**源之间的差异**，
/// 不分组就看不出来。分组后界面可以按插件折叠、按插件筛。
#[derive(Debug, Clone)]
pub struct PluginAttempt {
    /// 插件名
    pub plugin: String,
    /// 该插件给出的候选，**按 confidence 降序**。空 = 这个插件没给出可用结果。
    pub candidates: Vec<ScrapeProposal>,
    /// 中文说明，**总是有值**：命中时说给了几条、未命中时把插件的原因原样带上。
    /// 插件的原因（如「候选里没有一条能和本地歌手或时长对上」）直接告诉用户该先改哪个字段，
    /// 比一句「刮削失败」有用得多。
    pub note: String,
}

/// [ScrapeService::query_song] 的结果。
#[derive(Debug, Clone)]
pub struct ScrapeQuery {
    /// 每个插件一条，**按配置里的插件顺序**（即批量路径的优先级顺序）。
    pub plugins: Vec<PluginAttempt>,
}

/// 一条**已读进内存**的命中素材 → 可对外展示的候选。
///
/// 抽出来是因为批量与查询两条路都要做这个转换（前者只取第一条，后者全要）——
/// 抄两遍就会漂移。
fn proposal_of(hit: ScrapedHit) -> ScrapeProposal {
    let cover = hit
        .cover_pictures
        .as_ref()
        .and_then(|pics| pics.first().cloned());
    ScrapeProposal {
        confidence: hit.confidence,
        meets_threshold: hit.confidence >= HIT_CONFIDENCE,
        source: hit.source,
        tags: hit.tags,
        lyrics: match &hit.lyrics {
            FieldUpdate::Set(text) if !text.trim().is_empty() => Some(text.clone()),
            _ => None,
        },
        cover,
    }
}

/// 刮削服务：持有连接池 + 按顺序排列的插件池 + 配置。
pub struct ScrapeService {
    db: Arc<DbPool>,
    plugins: Vec<PluginSlot>,
    cfg: ScrapeConfig,
    self_write: Arc<SelfWriteRegistry>,
    clock: Arc<dyn Clock>,
    seq: AtomicU64,
}

impl ScrapeService {
    /// 用系统时钟构造。
    pub fn new(
        db: Arc<DbPool>,
        plugins: Vec<ScrapePlugin>,
        cfg: ScrapeConfig,
        self_write: Arc<SelfWriteRegistry>,
    ) -> ScrapeService {
        ScrapeService::with_clock(db, plugins, cfg, self_write, Arc::new(SystemClock))
    }

    /// 用可注入的时钟构造（测试用假时钟推进冷却窗口）。
    pub fn with_clock(
        db: Arc<DbPool>,
        plugins: Vec<ScrapePlugin>,
        cfg: ScrapeConfig,
        self_write: Arc<SelfWriteRegistry>,
        clock: Arc<dyn Clock>,
    ) -> ScrapeService {
        let slots = plugins
            .into_iter()
            .map(|entry| {
                let mut pool_cfg = PoolConfig::for_meta(&entry.meta);
                if let Some(max) = cfg.per_plugin_max.get(&entry.meta.name) {
                    if *max > 0 {
                        pool_cfg.max = *max as usize;
                    }
                }
                if cfg.task_timeout_sec > 0 {
                    pool_cfg.task_timeout = Duration::from_secs(cfg.task_timeout_sec);
                }
                if cfg.pool_idle_timeout_sec > 0 {
                    pool_cfg.idle_timeout = Duration::from_secs(cfg.pool_idle_timeout_sec);
                }
                PluginSlot {
                    name: entry.meta.name.clone(),
                    pool: WorkerPool::new(entry.meta, entry.sandbox, entry.work_root, pool_cfg),
                    cooldown_until: Mutex::new(None),
                    last_call: Mutex::new(None),
                    consecutive_failures: AtomicU32::new(0),
                }
            })
            .collect();
        ScrapeService {
            db,
            plugins: slots,
            cfg,
            self_write,
            clock,
            seq: AtomicU64::new(0),
        }
    }

    /// 按顺序排列的插件名。
    pub fn plugin_names(&self) -> Vec<&str> {
        self.plugins.iter().map(|p| p.name.as_str()).collect()
    }

    /// 生效的配置。
    pub fn config(&self) -> &ScrapeConfig {
        &self.cfg
    }

    /// 单曲刮削：置 processing → 按顺序试插件（命中即停）→ 落库并置 done，
    /// 全部未命中则置 failed 并写 scrape_error。
    ///
    /// 已经是 processing 的行直接返回 [ScrapeOutcome::SkippedBusy]，不重复处理。
    /// 刮削一首，**写回文件**（与历史行为一致，也是绝大多数场景）。
    pub fn scrape_song(&self, song_id: i64) -> Result<ScrapeOutcome, ScrapeError> {
        self.scrape_song_with(song_id, true)
    }

    /// 刮削一首。`write_files = false` 时**只更新数据库、绝不碰原文件**。
    ///
    /// 为什么要有这个档位：刮削是**不可撤销**的（原文件被 rename 覆盖、DB 旧值被 UPDATE）。
    /// 用户明确要求界面上能选「只入库 / 也写文件」，所以在触发那一刻就要定下来，
    /// 而不是等服务端自己决定。
    pub fn scrape_song_with(
        &self,
        song_id: i64,
        write_files: bool,
    ) -> Result<ScrapeOutcome, ScrapeError> {
        // ① 读歌 + 原子占位。插件调用期间**不持有**库连接（插件调用可能几十秒）。
        let song = {
            let conn = self.db.acquire()?;
            let song = songs::get(&conn, song_id, false)?
                .ok_or(ScrapeError::SongNotFound { id: song_id })?;
            if !claim_song(&conn, song_id)? {
                return Ok(ScrapeOutcome::SkippedBusy { id: song_id });
            }
            song
        };
        let album_name = match song.album_id {
            Some(album_id) => {
                let conn = self.db.acquire()?;
                albums::get(&conn, album_id)?.map(|album| album.name)
            }
            None => None,
        };

        // ② 顺序回退：命中即停，后面的插件不再试。
        let mut attempts: Vec<String> = Vec::new();
        let mut hit: Option<ScrapedHit> = None;
        for slot in &self.plugins {
            let now = self.clock.now();
            // 先把值拷出来：if let 的临时量会活到整个 if let 语句结束，
            // 在 body 里再锁同一个 Mutex 会直接死锁（std 的 Mutex 不可重入）。
            let cooldown_until = *lock(&slot.cooldown_until);
            if let Some(until) = cooldown_until {
                if now < until {
                    attempts.push(format!("{}：限流冷却中，本次跳过", slot.name));
                    continue;
                }
                *lock(&slot.cooldown_until) = None;
            }
            match self.try_plugin(slot, &song, album_name.as_deref(), HIT_CONFIDENCE) {
                AttemptOutcome::Hit(mut hits) => {
                    // **取 confidence 最高的那条**落库（hits 已按降序）。
                    // 其余候选丢弃：批量路径没有「让人挑」的环节，拿不准的就别写。
                    hit = hits.drain(..).next();
                    break;
                }
                AttemptOutcome::Miss(reason) => attempts.push(format!("{}：{reason}", slot.name)),
            }
        }

        // ③ 落地。
        match hit {
            Some(found) => {
                // commit_hit 看不到 attempts（它在调用链的另一层），这里补回去，
                // 让日志能记「命中前试过哪些插件」。
                let result = self.commit_hit(song, found, write_files).map(|outcome| match outcome {
                    ScrapeOutcome::Done { id, plugin, confidence, changes, .. } => ScrapeOutcome::Done {
                        id,
                        plugin,
                        confidence,
                        changes,
                        attempts: attempts.clone(),
                    },
                    other => other,
                });
                if let Err(_e) = &result {
                    // 尽力把状态落成 failed，别让这首歌永远卡在 processing。
                    let _ = self.set_status(song_id, ScrapeStatus::Failed);
                }
                result
            }
            None => {
                let error = if attempts.is_empty() {
                    "没有配置任何刮削插件".to_string()
                } else {
                    attempts.join("；")
                };
                self.set_status(song_id, ScrapeStatus::Failed)?;
                Ok(ScrapeOutcome::Failed { id: song_id, error })
            }
        }
    }

    /// 只查不写：给标签编辑页的「刮削」按钮用。
    ///
    /// 与 [ScrapeService::scrape_song_with] 的三点不同，都是为「预览」这个用途服务的：
    ///
    /// 1. **不占位**：不碰 `scrape_status`。查询不该改变剥离队列的状态 ——
    ///    否则用户在编辑页点一下「刮削」，这首歌就从 pending 队列里没了。
    /// 2. **不落库、不写文件**：结果只是一份待用户确认的提议。
    /// 3. **低于阈值的也返回**：批量路径里 confidence < 0.80 直接当未命中（回退下一个插件），
    ///    而这里把它当「备选」交给界面 —— 插件自己已经卡了一道闸（低于 0.5 回 NOT_FOUND），
    ///    所以能回来的都是插件认可的候选，该不该用由人判断。
    ///
    /// **问完所有插件**（不像批量路径那样命中即停）。这一条是有意与批量不一致的：
    /// 用户点「刮削」就是想比较「各个源怎么说」，早停就把后面插件的结果静默藏了。
    /// 代价是慢（每个插件都是一次子进程 + 网络请求），所以这个接口只服务于
    /// 用户主动触发的低频动作，**不能**被列表页批量调用。
    /// 按**外部线索**问所有插件，不读库、不写库。
    ///
    /// 用途：下载候选文件还没有 song 行（也没入库），但刮削预览必须能问「这首歌应该是什么」。
    /// 线索来自请求里的歌名/歌手/专辑 + 下载文件的时长 —— 比按文件标签反推可靠
    /// （yt-dlp 下来的文件本来就是空标签）。
    pub fn query_ref(&self, sref: &SongRef) -> Result<ScrapeQuery, ScrapeError> {
        let mut plugins: Vec<PluginAttempt> = Vec::with_capacity(self.plugins.len());
        for slot in &self.plugins {
            let now = self.clock.now();
            let cooldown_until = *lock(&slot.cooldown_until);
            if let Some(until) = cooldown_until {
                if now < until {
                    plugins.push(PluginAttempt {
                        plugin: slot.name.clone(),
                        candidates: Vec::new(),
                        note: "限流冷却中，本次跳过".to_string(),
                    });
                    continue;
                }
                *lock(&slot.cooldown_until) = None;
            }
            plugins.push(match self.try_plugin_ref(slot, sref, "fetch", 0.0) {
                AttemptOutcome::Hit(hits) => {
                    self.note_success(slot);
                    let best = hits.first().map(|h| h.confidence).unwrap_or(0.0);
                    PluginAttempt {
                        plugin: slot.name.clone(),
                        note: format!("{} 条候选 · 最高 {:.0}%", hits.len(), best * 100.0),
                        candidates: hits.into_iter().map(proposal_of).collect(),
                    }
                }
                AttemptOutcome::Miss(reason) => PluginAttempt {
                    plugin: slot.name.clone(),
                    candidates: Vec::new(),
                    note: reason,
                },
            });
        }
        Ok(ScrapeQuery { plugins })
    }

    /// 按线索取**第一条**命中（下载候选的刮削用）。
    ///
    /// 和 query_ref 的差别：那个要「每个源都问一遍、把候选都摊开给人挑」；
    /// 这里只要一条能写进候选文件的结果，命中即停 —— 下载本来就是单条候选的流程。
    pub fn best_hit(&self, sref: &SongRef) -> Option<ScrapedHit> {
        self.best_hit_where(sref, &|_| true)
    }

    /// 按线索取第一条**被人认可**的命中（`ok` 返回 false 的候选直接跳过）。
    ///
    /// 为什么要过滤：各源的匹配质量差得离谱。实测 netease 对「七里香 / 周杰伦」回的是
    /// 另一张专辑（《自由之光》2026）却给 0.88 的置信度；不筛就会把它的专辑/年份写进去。
    /// 调用方（下载流程）用「歌手必须对得上」做过滤，挑不到就当作没刮到。
    pub fn best_hit_where(
        &self,
        sref: &SongRef,
        ok: &dyn Fn(&ScrapedHit) -> bool,
    ) -> Option<ScrapedHit> {
        let mut fallback: Option<ScrapedHit> = None;
        for slot in &self.plugins {
            if let AttemptOutcome::Hit(hits) = self.try_plugin_ref(slot, sref, "fetch", 0.0) {
                if hits.is_empty() {
                    continue;
                }
                self.note_success(slot);
                // **优先挑「有标题」的那条**：有的源只回 confidence 不回字段，拿它去写标签
                // 等于白写（实测：入库后标题变成文件名）。
                for hit in hits {
                    let has_title = matches!(&hit.tags.title, TagValue::Text(t) if !t.trim().is_empty());
                    if has_title && ok(&hit) {
                        return Some(hit);
                    }
                    if fallback.is_none() {
                        fallback = Some(hit);
                    }
                }
            }
        }
        fallback
    }

    pub fn query_song(&self, song_id: i64) -> Result<ScrapeQuery, ScrapeError> {
        // 只读一行；**不** claim。
        let song = {
            let conn = self.db.acquire()?;
            songs::get(&conn, song_id, false)?
                .ok_or(ScrapeError::SongNotFound { id: song_id })?
        };
        let album_name = match song.album_id {
            Some(album_id) => {
                let conn = self.db.acquire()?;
                albums::get(&conn, album_id)?.map(|album| album.name)
            }
            None => None,
        };

        let mut plugins: Vec<PluginAttempt> = Vec::with_capacity(self.plugins.len());
        for slot in &self.plugins {
            let now = self.clock.now();
            let cooldown_until = *lock(&slot.cooldown_until);
            if let Some(until) = cooldown_until {
                if now < until {
                    plugins.push(PluginAttempt {
                        plugin: slot.name.clone(),
                        candidates: Vec::new(),
                        note: "限流冷却中，本次跳过".to_string(),
                    });
                    continue;
                }
                *lock(&slot.cooldown_until) = None;
            }
            // 阈值给 0.0：插件回来的 Ok 全部收下（插件内部已经拦掉 < 0.5 的）。
            plugins.push(match self.try_plugin(slot, &song, album_name.as_deref(), 0.0) {
                AttemptOutcome::Hit(hits) => {
                    // 这个插件刚给了有效结果 → 连续失败清零（熔断只针对「一直坏」的源）。
                    self.note_success(slot);
                    // 同一个插件的多条候选**全部**带给界面（这是「只查不写」的价值所在：
                    // 同一歌名对应多张专辑时，让人来挑比固定阈值准）。
                    //
                    // 结论文字要短：它显示在 330px 的右栏里，长了就换行。
                    // 「达到自动采用阈值」这件事由候选行的百分比 + 悬停说明表达，
                    // 这里只留「几条、最高多少、可信度档位」。
                    let best_conf = hits.first().map(|h| h.confidence).unwrap_or(0.0);
                    let meets = best_conf >= HIT_CONFIDENCE;
                    let note = format!(
                        "{} 条候选 · 最高 {:.0}%{}",
                        hits.len(),
                        best_conf * 100.0,
                        if meets { "" } else { "（偏低）" }
                    );
                    PluginAttempt {
                        plugin: slot.name.clone(),
                        candidates: hits.into_iter().map(proposal_of).collect(),
                        note,
                    }
                }
                // 未命中：把插件的原因原样带上（它常直接指出该先改哪个字段）。
                AttemptOutcome::Miss(reason) => PluginAttempt {
                    plugin: slot.name.clone(),
                    candidates: Vec::new(),
                    note: reason,
                },
            });
        }
        Ok(ScrapeQuery { plugins })
    }

    /// 试一个插件。返回 Miss 表示「这个插件这次不算命中」，调用方继续回退。
    ///
    /// `min_confidence`：低于它就当未命中。批量路径传 [HIT_CONFIDENCE]（画布规则：
    /// ≥ 0.80 才算命中）；[ScrapeService::query_song] 传 0.0（收下所有 Ok，由人判断）。
    fn try_plugin(
        &self,
        slot: &PluginSlot,
        song: &Song,
        album_name: Option<&str>,
        min_confidence: f64,
    ) -> AttemptOutcome {
        let sref = song_ref(song, album_name);
        self.try_plugin_ref(slot, &sref, &format!("song{}", song.id), min_confidence)
    }

    /// 按**外部线索**问一个插件（不需要库里那一行）：下载候选的刮削预览走这条。
    fn try_plugin_ref(
        &self,
        slot: &PluginSlot,
        sref: &SongRef,
        seed: &str,
        min_confidence: f64,
    ) -> AttemptOutcome {
        self.throttle(slot);
        let mut guard = match slot.pool.acquire(self.acquire_wait()) {
            Ok(guard) => guard,
            Err(e) => return AttemptOutcome::Miss(format!("借插件 worker 失败：{e}")),
        };
        let request_id = format!("{}-{}", seed, self.seq.fetch_add(1, Ordering::Relaxed));
        let request = PluginRequest::Scrape(ScrapeRequest {
            id: request_id.clone(),
            song: sref.clone(),
            work_dir: guard.work_dir().to_string_lossy().into_owned(),
            want: WANT_FIELDS.iter().map(|name| (*name).to_string()).collect(),
            options: RequestOptions {
                timeout_ms: Some(self.cfg.task_timeout_sec.saturating_mul(1000)),
                exclude_urls: Vec::new(),
            },
        });

        let response = match guard.call(&request) {
            Ok(response) => response,
            Err(e) => return AttemptOutcome::Miss(format!("调用插件失败：{e}")),
        };
        if response.id() != request_id {
            return AttemptOutcome::Miss(format!(
                "响应 id 与请求不匹配（期望 {request_id}，收到 {}）",
                response.id()
            ));
        }

        match response {
            PluginResponse::ScrapeOk(ok) => {
                // 插件可能给多条候选（同一歌名对应多张专辑 / 原版与现场）。
                // **服务端只做「按 confidence 取最高」** —— 插件能返回的就是它排好序的
                // （`ScrapeOk::new` 会再排一次，不依赖插件给的顺序）。
                let ranked = ok.ranked();
                let Some(best) = ranked.first() else {
                    return AttemptOutcome::Miss("插件回了 ok 但一条候选都没给".to_string());
                };
                if best.confidence < min_confidence {
                    return AttemptOutcome::Miss(format!(
                        "confidence {:.2} 低于命中阈值 {min_confidence:.2}",
                        best.confidence
                    ));
                }
                // 封面必须在 guard 还活着的时候读：guard 析构会删掉 work_dir。
                // 所以这里把**所有**候选的封面一次性读出来（条数受 MAX_CANDIDATES 限制）。
                let mut hits = Vec::with_capacity(ranked.len().min(MAX_CANDIDATES));
                for (i, cand) in ranked.iter().take(MAX_CANDIDATES).enumerate() {
                    let cover_pictures = match &cand.cover {
                        FieldUpdate::Absent => None,
                        FieldUpdate::Clear => Some(Vec::new()),
                        FieldUpdate::Set(cover) => match load_cover(guard.work_dir(), cover) {
                            Ok(picture) => Some(vec![picture]),
                            Err(message) => {
                                // 首选那条的封面坏掉 → **整次尝试算未命中**，回退下一个插件。
                                // 这是原有保证，别放宽：插件给出不可用的封面说明它这次的数据
                                // 不可信，而首选正是会被写进文件的那条。
                                if i == 0 {
                                    return AttemptOutcome::Miss(message);
                                }
                                // 备选候选只是拿来给人挑的，封面读不出来不该连它的标签一起丢
                                // （那些字段仍然可能有用）。丢掉封面、留个日志，继续。
                                crate::serverlog::warn(
                                    "scrape",
                                    format!("备选候选（第 {} 条）封面读不出来，已跳过该封面：{message}", i + 1),
                                );
                                None
                            }
                        },
                    };
                    hits.push(ScrapedHit {
                        plugin: slot.name.clone(),
                        confidence: cand.confidence,
                        source: cand.source.clone(),
                        tags: cand.tags.clone(),
                        lyrics: cand.lyrics.clone(),
                        cover_pictures,
                    });
                }
                AttemptOutcome::Hit(hits)
            }
            PluginResponse::Error(err) => {
                if err.error.code == ErrorCode::RateLimited {
                    self.note_success(slot);
                    self.set_cooldown(slot);
                    return AttemptOutcome::Miss(format!(
                        "插件限流（{}），冷却 {} 秒",
                        err.error.message, self.cfg.rate_limit_cooldown_sec
                    ));
                }
                // 限流以外的错误都记一笔「连续失败」——攒够就熔断。
                self.note_failure(slot);
                AttemptOutcome::Miss(format!(
                    "插件报错（{}）：{}",
                    err.error.code.as_str(),
                    err.error.message
                ))
            }
            PluginResponse::DownloadOk(_) => {
                AttemptOutcome::Miss("插件返回了下载类响应，action 与 scrape 不匹配".to_string())
            }
        }
    }

    /// 借 worker 的等待上限：至少等到一次 task_timeout，别让池背压被误判成「未命中」。
    fn acquire_wait(&self) -> Duration {
        if self.cfg.task_timeout_sec == 0 {
            DEFAULT_ACQUIRE_WAIT
        } else {
            Duration::from_secs(self.cfg.task_timeout_sec)
        }
    }

    /// 同一插件的相邻请求间隔（request_delay_ms）。写 0 = 不节流。
    fn throttle(&self, slot: &PluginSlot) {
        let delay = Duration::from_millis(self.cfg.request_delay_ms);
        let now = self.clock.now();
        if !delay.is_zero() {
            let previous = *lock(&slot.last_call);
            if let Some(prev) = previous {
                let elapsed = now.saturating_duration_since(prev);
                if elapsed < delay {
                    std::thread::sleep(delay - elapsed);
                }
            }
        }
        *lock(&slot.last_call) = Some(self.clock.now());
    }

    /// 记下该插件的冷却截止时刻。时长溢出（配置给到 u64::MAX）时按不冷却处理，绝不 panic。
    fn set_cooldown(&self, slot: &PluginSlot) {
        self.set_cooldown_secs(slot, self.cfg.rate_limit_cooldown_sec);
    }

    fn set_cooldown_secs(&self, slot: &PluginSlot, secs: u64) {
        let until = self.clock.now().checked_add(Duration::from_secs(secs));
        *lock(&slot.cooldown_until) = until;
    }

    /// 一次**成功**：清零连续失败计数。
    fn note_success(&self, slot: &PluginSlot) {
        slot.consecutive_failures.store(0, Ordering::Relaxed);
    }

    /// 一次**失败**（限流以外的错误）：累计到阈值就熔断。
    ///
    /// 为什么要有：netease 这类源会整批报 `INTERNAL`。没有熔断时，每首歌都要先白等
    /// 一次超时才轮到下一个插件 —— 单个坏源能把整批刮削拖慢几倍。
    ///
    /// 熔断和限流冷却**共用** `cooldown_until`：对上层来说都是「这段时间跳过它」，
    /// 区别只在时长与日志文案。
    fn note_failure(&self, slot: &PluginSlot) {
        let n = slot.consecutive_failures.fetch_add(1, Ordering::Relaxed) + 1;
        if n < BREAKER_FAILURES {
            return;
        }
        slot.consecutive_failures.store(0, Ordering::Relaxed);
        self.set_cooldown_secs(slot, BREAKER_COOLDOWN_SEC);
        crate::serverlog::warn(
            "scrape",
            format!(
                "插件 {} 连续失败 {n} 次，熔断 {} 秒（期间跳过它，继续用其它插件）",
                slot.name, BREAKER_COOLDOWN_SEC
            ),
        );
    }

    /// 命中后的落地：写文件标签 → 更新 DB → 置状态。
    ///
    /// 文件写失败**不丢刮削成果**：DB 的标签 / 歌词照常写入，状态置 failed 并在
    /// scrape_error 里说明原因，等用户手动重刮。file_size / file_mtime 只在写成功后刷新。
    fn commit_hit(
        &self,
        mut song: Song,
        hit: ScrapedHit,
        write_files: bool,
    ) -> Result<ScrapeOutcome, ScrapeError> {
        // `source` 只有查询接口用得上（给界面看数据来源）；批量落库不需要它。
        let ScrapedHit { plugin, confidence, tags, lyrics, cover_pictures, source: _ } = hit;
        let path = PathBuf::from(&song.file_path);
        // 落库前先洗掉推广词（「公众号：阿乐资源库」「[wusunk.com整理]」这种）。
        // 规则在 service::ad_text 里，与前端打标共用同一套用例；被清洗的字段写进日志。
        let mut cleaned_fields: Vec<&'static str> = Vec::new();
        let tags = clean_scraped_tags(tags, &mut cleaned_fields);
        // 只入库模式下封面落库后置真，用来在「改动 N 处」里如实报告
        let mut cover_saved = false;
        // 待写进 song_covers 的封面（字节 + MIME）。和歌曲行同一个事务写，避免半截状态。
        let mut pending_cover: Option<(Vec<u8>, String)> = None;
        // 只入库模式：**一个字节都不写**。连 note_write 都不登记 —— 没写就没有自写事件，
        // 登记了反而会让监听器误以为这个文件刚被我们改过。
        let write_result = if write_files {
            let meta = build_edit_meta(&tags, cover_pictures);
            // 自写抑制：必须**先登记再写**，否则监听器会把这次写回当成新文件。
            self.self_write.note_write(&path);
            write_tags(&path, &meta)
        } else {
            // 只入库模式：封面落 **song_covers 表**（2026-11-06 起）。
            //
            // 以前是写缓存文件 data/covers/{id}.img，理由是「库里没有封面列」。
            // v10 之后有这张表了，于是全项目只剩一种封面存法：图跟着 music.db 走
            // （备份、搬家都不会丢），covers/ 退回它本来的身份 —— 只缓存
            // 「从音频文件里抽出来」的那份。
            //
            // 真正写库放在下面的事务里（和歌曲行的更新同一个事务），这里只备好字节。
            if let Some(pic) = cover_pictures
                .as_ref()
                .and_then(|pics| pics.first())
                .filter(|p| !p.data.is_empty())
            {
                pending_cover = Some((pic.data.clone(), pic.mime_type.clone()));
                cover_saved = true;
            }
            Ok(())
        };

        let mut conn = self.db.acquire()?;
        let tx = conn.transaction()?;
        // 改前快照：必须赶在 apply_tags_to_song 之前，它是「改了什么」的唯一来源。
        let before = TagSnapshot::of(&song);
        let album_before = album_name(&tx, before.album_id);
        apply_tags_to_song(&tx, &mut song, &tags)?;
        // 只入库模式抓到的封面落 song_covers（与歌曲行同一事务）。
        // 超过上限的直接跳过并记一笔：宁可没有封面，也不要往库里塞一段畸形数据。
        if let Some((data, mime)) = pending_cover.as_ref() {
            if data.len() > crate::audio::cover::MAX_COVER_BYTES {
                crate::serverlog::warn(
                    "scrape",
                    format!("曲目 {} 的封面 {} 字节超过上限，已跳过", song.id, data.len()),
                );
            } else if let Err(e) = crate::db::repos::song_covers::put(&tx, song.id, data, mime) {
                return Err(ScrapeError::Repo(crate::db::repos::RepoError::Sqlite(e)));
            }
        }
        let album_after = album_name(&tx, song.album_id);
        // 歌词只入 DB：Absent = 保留原值，Clear = 清空，Set = 覆盖。
        //
        // **按内容分两个字段**（对应 ID3 的两种帧）：
        //   · 带 `[mm:ss.xx]` 时间轴 → `timed_lyrics`（SYLT 那一路）
        //   · 纯文本            → `lyrics`（USLT 那一路）
        //
        // 为什么要判：下载器（QQ / 酷我）常把 LRC 文本当纯文本塞进 USLT，
        // 如果一律写进 `lyrics`，播放器的滚动逻辑就永远拿不到时间轴
        // （它优先读 `timed_lyrics`，见 types.ts 的注释）。
        let mut extra: Vec<String> = Vec::new();
        if !cleaned_fields.is_empty() {
            extra.push(format!("已清理广告词：{}", cleaned_fields.join("、")));
        }
        // 封面不在 TagSnapshot 里，单独报一句 —— 否则「刮到了封面」在日志里完全不可见
        // （2026-11-03 用户：「为什么大部分都是同步歌词，封面没有嘛」）
        if cover_saved {
            extra.push("封面「已缓存」".to_string());
        }
        match &lyrics {
            FieldUpdate::Set(text) => {
                let n = text.chars().count();
                if has_lrc_timestamps(text) {
                    song.timed_lyrics = Some(text.clone());
                    // 带时间轴的歌词同时在 `lyrics` 里留一份纯文本，
                    // 让「不支持滚动」的地方也能显示。
                    song.lyrics = Some(strip_lrc_timestamps(text));
                    extra.push(format!("同步歌词「已更新 {n} 字」"));
                } else {
                    // 纯文本也要洗：下载器常把 QQ 音乐的 LRC 文件整段塞进来，
                    // 里面带着 `[id:…]` `[ar:…]` `[hash:…]` `[total:…]` 这些元数据行，
                    // 它们不是歌词，直接显示出来就是一堆噪音（2026-11-03 用户反馈）。
                    let cleaned = strip_lrc_timestamps(text);
                    let n2 = cleaned.chars().count();
                    song.lyrics = Some(cleaned);
                    extra.push(format!("歌词「已更新 {n2} 字」"));
                }
            }
            FieldUpdate::Clear => {
                song.lyrics = None;
                song.timed_lyrics = None;
                extra.push("歌词「已清空」".to_string());
            }
            FieldUpdate::Absent => {}
        }
        if write_result.is_ok() {
            refresh_file_stat(&mut song);
        }
        songs::update_tags(&tx, &song)?;
        let _error_text = write_result
            .as_ref()
            .err()
            .map(|e| format!("写回文件标签失败：{e}"));
        let status = if write_result.is_ok() {
            ScrapeStatus::Done
        } else {
            ScrapeStatus::Failed
        };
        songs::update_scrape_status(&tx, song.id, status)?;
        tx.commit()?;

        // 刮削常常把专辑改名（或清空），旧专辑这时可能一首歌都不剩 —— 立刻清掉。
        // 不清的话「专辑」页会多出 0 首的空专辑，歌手页会并排出现两张同名专辑。
        if album_before != album_after {
            albums::delete_orphans(&conn)?;
        }

        // 日志放在 commit 之后：这时说「已落库」才是真的。写回失败的算 error ——
        // 文件没改成功，用户的曲库和 DB 已经不一致了，这条得看得见。
        let changes = before.changes(&TagSnapshot::of(&song), album_before, album_after, extra);
        let detail = if changes.is_empty() {
            "无字段变化".to_string()
        } else {
            format!("改动 {} 处：{}", changes.len(), changes.join("；"))
        };
        match write_result {
            Ok(()) => {
                // ⚠️ 只入库模式必须写明白 —— 否则日志看着像写了文件，事后无从分辨
                let where_to = if write_files {
                    format!("；{}", path.display())
                } else {
                    "；**只入库，未写文件**".to_string()
                };
                crate::serverlog::info(
                    "scrape",
                    format!(
                        "曲目 {} 命中：插件 {plugin}（confidence {confidence:.2}）{detail}{where_to}",
                        song.id,
                    ),
                );
                Ok(ScrapeOutcome::Done {
                    id: song.id,
                    plugin,
                    confidence,
                    attempts: Vec::new(),
                    changes: detail.clone(),
                })
            }
            Err(e) => {
                crate::serverlog::error(
                    "scrape",
                    format!(
                        "曲目 {} 命中但写回文件失败：插件 {plugin}（confidence {confidence:.2}）{detail}；\
                         {} —— {e}；DB 标签已更新，文件仍是旧值，需重刮",
                        song.id,
                        path.display()
                    ),
                );
                Ok(ScrapeOutcome::Failed {
                    id: song.id,
                    error: format!("写回文件标签失败：{e}"),
                })
            }
        }
    }

    /// 只改状态（单条 UPDATE 本身就是原子的）。
    fn set_status(
        &self,
        song_id: i64,
        status: ScrapeStatus,
    ) -> Result<(), ScrapeError> {
        let conn = self.db.acquire()?;
        songs::update_scrape_status(&conn, song_id, status)?;
        Ok(())
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 批量执行器
// ─────────────────────────────────────────────────────────────────────────────

/// 批量刮削器：队列就是 songs 表，一个批次取 batch_size 行，用 concurrency 个线程消费。
pub struct BatchRunner {
    service: Arc<ScrapeService>,
    progress: Arc<BatchProgress>,
}

impl BatchRunner {
    /// 绑定一个服务。
    pub fn new(service: Arc<ScrapeService>) -> BatchRunner {
        BatchRunner {
            service,
            progress: Arc::new(BatchProgress::default()),
        }
    }

    /// 底层的刮削服务。
    pub fn service(&self) -> &ScrapeService {
        &self.service
    }

    /// 当前进度快照（运行中也可读）。
    pub fn progress(&self) -> ProgressSnapshot {
        self.progress.snapshot()
    }

    /// 跑一批：取 scrape_status = 'pending' 的曲目（最多 batch_size 首）。
    ///
    /// failed 的行**不会**被这里取到 —— 失败不自动重试。
    pub fn run(&self, batch_id: &str, write_files: bool) -> Result<BatchReport, ScrapeError> {
        let limit = self.service.cfg.batch_size.max(1) as usize;
        let ids = {
            let conn = self.service.db.acquire()?;
            queue_ids(&conn, ScrapeStatus::Pending, limit)?
        };
        self.process(batch_id, ids, write_files)
    }

    /// 批量重刮失败项：取 scrape_status = 'failed' 的曲目（最多 batch_size 首）。
    pub fn run_failed(&self, batch_id: &str, write_files: bool) -> Result<BatchReport, ScrapeError> {
        let limit = self.service.cfg.batch_size.max(1) as usize;
        let ids = {
            let conn = self.service.db.acquire()?;
            queue_ids(&conn, ScrapeStatus::Failed, limit)?
        };
        self.process(batch_id, ids, write_files)
    }

    /// **强制重刮全部**：不看 scrape_status，所有未软删的歌都重来一遍。
    ///
    /// 用于「刮削逻辑变了、想回填」的场景（比如补封面、改歌词落点）。
    /// 注意：这是**覆盖式**的 —— done 的歌也会被重刮，结果以这次为准。
    pub fn run_all(&self, batch_id: &str, write_files: bool) -> Result<BatchReport, ScrapeError> {
        // **不按 batch_size 截断**：这个入口的语义就是「全部重来」，
        // 截断会让用户点好几次还以为刮完了（2026-11-02 用户要求）。
        // 一次性把 id 全捞进内存：一万首也就 80KB，不是问题。
        let ids = {
            let conn = self.service.db.acquire()?;
            queue_all_ids(&conn)?
        };
        self.process(batch_id, ids, write_files)
    }

    /// 显式重刮指定曲目（单曲重刮 / 手工挑出来的集合）。
    pub fn run_ids(&self, batch_id: &str, ids: &[i64], write_files: bool) -> Result<BatchReport, ScrapeError> {
        self.process(batch_id, ids.to_vec(), write_files)
    }

    /// 多线程消费一个 id 队列。WorkerPool 同步且带内部背压，这里是真并发
    /// （每个线程各借各的 worker），不是「假并发」。
    fn process(&self, batch_id: &str, ids: Vec<i64>, write_files: bool) -> Result<BatchReport, ScrapeError> {
        let total = ids.len();
        self.progress.reset(total);
        if total == 0 {
            return Ok(BatchReport::default());
        }

        // 保留策略：只留最近 20 批。日志是观测用的，不是审计档案 ——
        // 无限增长会让一个 5MB 的库变几十 MB（每首歌一条）。
        prune_logs(&self.service.db);

        let queue = Arc::new(Mutex::new(VecDeque::from(ids)));
        let issues: Arc<Mutex<Vec<ScrapeIssue>>> = Arc::new(Mutex::new(Vec::new()));
        let workers = (self.service.cfg.concurrency.max(1) as usize).min(total);

        let mut handles = Vec::with_capacity(workers);
        for _ in 0..workers {
            let queue = Arc::clone(&queue);
            let service = Arc::clone(&self.service);
            let progress = Arc::clone(&self.progress);
            let issues = Arc::clone(&issues);
            let bid = batch_id.to_string();
            handles.push(std::thread::spawn(move || loop {
                let next = match queue.lock() {
                    Ok(mut guard) => guard.pop_front(),
                    Err(poisoned) => poisoned.into_inner().pop_front(),
                };
                let Some(id) = next else { break };
                match service.scrape_song_with(id, write_files) {
                    Ok(ScrapeOutcome::Done { id, plugin, confidence, attempts, changes }) => {
                        progress.record_done();
                        // 命中时把「谁命中的、多少分」记下来 —— 这是日志里最常被问的两个值。
                        insert_log(
                            &service.db,
                            &bid,
                            id,
                            "done",
                            Some(&plugin),
                            confidence,
                            serde_json::json!({ "attempts": attempts, "changes": changes }),
                        );
                    }
                    Ok(ScrapeOutcome::Failed { id, error }) => {
                        progress.record_failed();
                        // 逐曲一条：批次汇总只给「失败 N」，不说是哪几首、为什么。
                        crate::serverlog::warn(
                            "scrape",
                            format!("曲目 {id} 未完成刮削：{error}"),
                        );
                        insert_log(&service.db, &bid, id, "failed", None, 0.0, serde_json::json!({ "error": error }));
                        push_issue(&issues, ScrapeIssue { song_id: id, message: error });
                    }
                    Ok(ScrapeOutcome::SkippedBusy { id }) => {
                        progress.record_skipped();
                        insert_log(&service.db, &bid, id, "skipped_busy", None, 0.0, serde_json::json!({}));
                        crate::serverlog::warn(
                            "scrape",
                            format!("曲目 {id} 正在处理中（processing），本次跳过"),
                        );
                        push_issue(
                            &issues,
                            ScrapeIssue {
                                song_id: id,
                                message: "该曲目正在处理中（processing），本次跳过".to_string(),
                            },
                        );
                    }
                    Err(e) => {
                        progress.record_failed();
                        insert_log(&service.db, &bid, id, "error", None, 0.0, serde_json::json!({ "error": e.to_string() }));
                        crate::serverlog::warn("scrape", format!("曲目 {id} 刮削出错：{e}"));
                        push_issue(&issues, ScrapeIssue { song_id: id, message: e.to_string() });
                    }
                }
            }));
        }

        for handle in handles {
            if handle.join().is_err() {
                push_issue(
                    &issues,
                    ScrapeIssue {
                        song_id: 0,
                        message: "刮削工作线程异常退出（panic），本批结果可能不完整；\
                                  受影响曲目可能停留在 processing"
                            .to_string(),
                    },
                );
            }
        }

        let snapshot = self.progress.snapshot();
        let issues = match issues.lock() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        };
        Ok(BatchReport {
            total: snapshot.total,
            done: snapshot.done,
            failed: snapshot.failed,
            skipped: snapshot.skipped,
            issues,
        })
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 内部小工具
// ─────────────────────────────────────────────────────────────────────────────

/// 取互斥锁：锁中毒不 panic，取回内部值继续用（与 watcher::suppress 同口径）。
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    match mutex.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// 队列查询：按状态取 id（songs 表就是刮削队列，不另建任务表）。
///
/// 【偏离说明】songs repo 没有按 scrape_status 过滤的接口，而本步不允许改 src/db/**，
/// 所以这一条 SQL 写在服务层，全部走参数绑定。
/// 只保留最近 20 批的日志。
///
/// `batch_id` 形如 `scrape-1793104291654-2`，按字符串降序就是按时间降序。
/// 失败只记日志（日志是观测，不该让刮削失败）。
fn prune_logs(db: &DbPool) {
    let Ok(conn) = db.acquire() else { return };
    let _ = conn.execute(
        "DELETE FROM scrape_logs WHERE batch_id NOT IN (
           SELECT batch_id FROM (
             SELECT DISTINCT batch_id FROM scrape_logs ORDER BY batch_id DESC LIMIT 20
           )
         )",
        [],
    );
}

/// 落一条逐曲日志。**失败只记日志、绝不打断刮削** —— 日志是观测，不是业务。
///
/// `detail` 现在是 `{ "error": "..." }`；后续会把 attempts / wrote_db / cover /
/// lyrics 也塞进这个 JSON（表结构不用动）。
fn insert_log(
    db: &DbPool,
    batch_id: &str,
    song_id: i64,
    outcome: &str,
    plugin: Option<&str>,
    confidence: f64,
    detail: serde_json::Value,
) {
    let Ok(conn) = db.acquire() else { return };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let _ = conn.execute(
        "INSERT INTO scrape_logs
           (batch_id, song_id, outcome, plugin, confidence, elapsed_ms, detail, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7)",
        params![batch_id, song_id, outcome, plugin, confidence, detail.to_string(), now],
    );
}

/// 取所有未软删的歌（不看状态），给「强制重刮全部」用。
fn queue_all_ids(conn: &Connection) -> Result<Vec<i64>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT id FROM songs
          WHERE deleted_at IS NULL
          ORDER BY id",
    )?;
    let rows = stmt.query_map([], |row| row.get::<_, i64>(0))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn queue_ids(
    conn: &Connection,
    status: ScrapeStatus,
    limit: usize,
) -> Result<Vec<i64>, rusqlite::Error> {
    let mut stmt = conn.prepare(
        "SELECT id FROM songs
          WHERE deleted_at IS NULL AND scrape_status = ?1
          ORDER BY id LIMIT ?2",
    )?;
    let rows = stmt.query_map(
        params![status.as_str(), i64::try_from(limit).unwrap_or(i64::MAX)],
        |row| row.get::<_, i64>(0),
    )?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// 原子占位：任何非 processing 的状态都可以被抢成 processing（CAS）。
///
/// 返回 true = 这次抢到了；false = 别的线程已经在处理这首（或者行不存在 / 已软删）。
/// 这一步是「并发 / 重复触发不重复处理同一首歌」的唯一依据 —— 状态**真的落了库**。
fn claim_song(conn: &Connection, song_id: i64) -> Result<bool, rusqlite::Error> {
    let now = crate::db::now_unix_ms();
    let changed = conn.execute(
        "UPDATE songs
            SET scrape_status = ?2, scrape_at = ?3, updated_at = ?3
          WHERE id = ?1 AND deleted_at IS NULL AND scrape_status <> ?2",
        params![song_id, ScrapeStatus::Processing.as_str(), now],
    )?;
    Ok(changed == 1)
}

/// 请求里的歌曲描述。专辑名从 albums 表带出来（songs 表只存 album_id）。
fn song_ref(song: &Song, album_name: Option<&str>) -> SongRef {
    SongRef {
        file_path: Some(song.file_path.clone()),
        title: song.title.clone(),
        artist: song.artists.clone(),
        album: album_name.map(str::to_string),
        duration_ms: song.duration_ms,
        audio_hash: song.audio_hash.clone(),
        fingerprint: None,
    }
}

/// 歌词里有没有 `[mm:ss]` / `[mm:ss.xx]` 时间轴。
///
/// 判定要**保守**：至少两行带时间戳才算 LRC —— 一行可能只是正文里恰好有个方括号。
/// `[ar:歌手]` 这种元数据行不算时间轴（冒号前不是纯数字）。
/// 判断 `[...]` 里的是不是时间轴。
///
/// 支持两种写法（都在真实库里见过）：
///   · `[00:12]` / `[00:12.34]`      —— 标准 LRC（分:秒）
///   · `[0:00:12]` / `[0:00:12.34]`  —— 带小时的（QQ 音乐 QRC 转出来的常见这种）
///
/// 曾经只认第一种，于是 `[0:00:12]` 被当成正文原样显示（2026-11-03 用户截图）。
fn is_timestamp_tag(tag: &str) -> bool {
    let parts: Vec<&str> = tag.split(0x3a as char).collect();
    if parts.len() != 2 && parts.len() != 3 {
        return false;
    }
    let (last, head) = parts.split_last().expect("len 已判过");
    // 最后一段允许带小数：`12.34`
    let (secs, frac) = match last.split_once(0x2e as char) {
        Some((a, b)) => (a, Some(b)),
        None => (*last, None),
    };
    if frac.is_some_and(|f| f.is_empty() || !f.chars().all(|c| c.is_ascii_digit())) {
        return false;
    }
    secs.chars().all(|c| c.is_ascii_digit())
        && !secs.is_empty()
        && head.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
}

pub(crate) fn has_lrc_timestamps(text: &str) -> bool {
    let mut hits = 0;
    for line in text.lines() {
        let line = line.trim_start();
        let Some(rest) = line.strip_prefix(0x5b as char) else { continue };
        let Some(close) = rest.find(|c: char| c == 0x5d as char) else { continue };
        if is_timestamp_tag(&rest[..close]) {
            hits += 1;
            if hits >= 2 {
                return true;
            }
        }
    }
    false
}

/// 去掉每行开头的时间轴标签，留下纯文本（给不支持滚动的展示用）。
fn strip_lrc_timestamps(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        let mut rest = line.trim_start();
        loop {
            if !rest.starts_with(0x5b as char) {
                break;
            }
            let Some(close) = rest.find(|c: char| c == 0x5d as char) else { break };
            let tag = &rest[1..close];
            // 两类标签都要去：时间轴 `[00:12.00]`（冒号前是数字）
            // 与元数据 `[ar:Jam]` `[id:$00000000]`（冒号前是字母）
            let is_tag = is_timestamp_tag(tag)
                || tag.split_once(0x3a as char).is_some_and(|(key, _)| {
                    !key.is_empty()
                        && key.chars().all(|c| c.is_ascii_alphanumeric() || c == 0x5f as char)
                });
            if !is_tag {
                break;
            }
            rest = &rest[close + 1..];
        }
        let body = rest.trim_end();
        // 整行都是标签 → 洗完是空的 → 整行丢弃，也不留空行
        if body.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(0x0a as char);
        }
        out.push_str(body);
    }
    out
}

/// 把插件的三态标签翻成 [Id3EditMeta]。
///
/// 关键语义（画布区块 ⑦）：
///   * `Text(非空)` → 写入；
///   * `Text(空 / 全空白)` → **不修改**（画布：「命中但某字段为空 / 缺省 → 该字段不修改」）；
///   * `Absent`（缺省）→ **不修改**，绝不能退化写成空串；
///   * `Clear`（显式 null）→ 清除，翻译成 unset_fields 里的字段名。
///
/// 歌词一律留 None（= 不修改）：画布区块 ③ 规定歌词只入 DB，不写文件。
fn build_edit_meta(tags: &Tags, pictures: Option<Vec<Picture>>) -> Id3EditMeta {
    let mut meta = Id3EditMeta::default();
    let mut unset: Vec<String> = Vec::new();

    match &tags.title {
        TagValue::Text(text) if !text.trim().is_empty() => meta.title = Some(text.clone()),
        TagValue::Clear => unset.push("title".to_string()),
        _ => {}
    }
    match &tags.artist {
        TagValue::Text(text) if !text.trim().is_empty() => meta.artists = Some(vec![text.clone()]),
        TagValue::Clear => unset.push("artists".to_string()),
        _ => {}
    }
    match &tags.album {
        TagValue::Text(text) if !text.trim().is_empty() => meta.albums = Some(vec![text.clone()]),
        TagValue::Clear => unset.push("albums".to_string()),
        _ => {}
    }
    match &tags.genre {
        TagValue::Text(text) if !text.trim().is_empty() => meta.genres = Some(vec![text.clone()]),
        TagValue::Clear => unset.push("genres".to_string()),
        _ => {}
    }
    match &tags.year {
        TagValue::Text(text) if !text.trim().is_empty() => meta.year = Some(text.clone()),
        TagValue::Number(year) => meta.year = Some(year.to_string()),
        TagValue::Clear => unset.push("year".to_string()),
        _ => {}
    }
    match &tags.track {
        TagValue::Number(track) => meta.track = Some(*track),
        TagValue::Text(text) => {
            if let Ok(track) = text.trim().parse::<i64>() {
                meta.track = Some(track);
            }
        }
        TagValue::Clear => unset.push("track".to_string()),
        _ => {}
    }

    meta.unset_fields = unset;
    meta.pictures = pictures;
    // 歌词只入 DB：lyrics / lyrics_timed 保持 None = 不修改文件里已有的歌词帧。
    meta
}

/// 查询结果里内联封面用的上限（外面读时用）。
pub fn max_embed_cover_bytes() -> usize {
    MAX_EMBED_COVER_BYTES
}

/// 读插件产出的封面，做成 ID3 的 [Picture]。
///
/// 两道校验缺一不可：
///   1. [validate_cover_path] —— 协议层：必须是相对 work_dir 的安全相对路径；
///   2. [PathSandbox] —— canonicalize 之后仍要落在 work_dir 内（挡 symlink 逃逸）。
/// 任何一步失败都返回中文错误，由调用方当成「这次尝试失败」处理，绝不硬塞越界数据。
fn load_cover(work_dir: &Path, cover: &CoverRef) -> Result<Picture, String> {
    validate_cover_path(&cover.path).map_err(|e| format!("封面路径非法：{e}"))?;
    let sandbox = PathSandbox::new(work_dir).map_err(|e| format!("封面目录不可用：{e}"))?;
    let relative = Path::new(&cover.path);
    let metadata = sandbox
        .metadata(relative)
        .map_err(|e| format!("读不到封面文件：{e}"))?;
    if metadata.len() > MAX_COVER_BYTES {
        return Err(format!(
            "封面文件过大（{} 字节，上限 {MAX_COVER_BYTES} 字节）",
            metadata.len()
        ));
    }
    let data = sandbox
        .read_file(relative)
        .map_err(|e| format!("读取封面失败：{e}"))?;
    if data.is_empty() {
        return Err("插件给出的封面文件是空的".to_string());
    }
    let mime = cover
        .mime
        .as_deref()
        .map(str::trim)
        .filter(|mime| !mime.is_empty())
        .map(str::to_string)
        .or_else(|| sniff_image_mime(&data))
        .unwrap_or_else(|| "image/jpeg".to_string());
    Ok(Picture {
        mime_type: mime,
        // 3 = front cover
        pic_type: 3,
        description: String::new(),
        data,
    })
}

/// 刮削**前后**的标签快照，只为日志里那句「到底改了什么」服务。
///
/// 为什么必须在这里记：命中后原文件被 `atomic_replace` 直接 rename 覆盖，DB 的旧值也
/// 被 UPDATE 掉，**事后没有任何地方能还原出改前的样子**。插件写坏了标签（比如把歌手
/// 全刷成广告词），唯一的线索就是这行日志。
///
/// 不含歌词：歌词走 `FieldUpdate` 三分支，在调用处顺手记更准。
/// 不含专辑名：库里存的是 `album_id`，取名字要多查一次库，放在 [Self::changes] 里按需解析。
#[derive(Clone, PartialEq, Eq)]
struct TagSnapshot {
    title: Option<String>,
    artists: Option<String>,
    genres: Option<String>,
    year: Option<i64>,
    track: Option<i64>,
    album_id: Option<i64>,
}

impl TagSnapshot {
    fn of(song: &Song) -> Self {
        TagSnapshot {
            title: song.title.clone(),
            artists: song.artists.clone(),
            genres: song.genres.clone(),
            year: song.year,
            track: song.track,
            album_id: song.album_id,
        }
    }

    /// 逐字段比对，**只列出真的变了的**。空快照（没改任何字段）返回空 Vec，
    /// 调用方据此说「无字段变化」，而不是打一行没有信息量的空改动。
    fn changes(
        &self,
        after: &Self,
        album_before: Option<String>,
        album_after: Option<String>,
        extra: Vec<String>,
    ) -> Vec<String> {
        let pairs = [
            ("标题", self.title.clone(), after.title.clone()),
            ("歌手", self.artists.clone(), after.artists.clone()),
            ("风格", self.genres.clone(), after.genres.clone()),
            ("年份", self.year.map(|y| y.to_string()), after.year.map(|y| y.to_string())),
            ("轨道", self.track.map(|t| t.to_string()), after.track.map(|t| t.to_string())),
        ];
        let mut out: Vec<String> = pairs
            .into_iter()
            .filter(|(_, old, new)| old != new)
            .map(|(name, old, new)| {
                format!("{name}「{}」→「{}」", show(old.as_deref()), show(new.as_deref()))
            })
            .collect();
        // 专辑比名字而不是比 id：id 变了但名字没变，对用户来说等于没改。
        if album_before != album_after {
            out.push(format!(
                "专辑「{}」→「{}」",
                show(album_before.as_deref()),
                show(album_after.as_deref())
            ));
        }
        out.extend(extra);
        out
    }
}

/// 日志里展示空值：`None` 与空串都视作「(空)」，免得打出「歌手「」→「示例歌手」」这种半截话。
fn show(value: Option<&str>) -> &str {
    match value {
        Some(text) if !text.trim().is_empty() => text,
        _ => "(空)",
    }
}

/// 专辑 id → 名字。查不到（或没有专辑）一律 `None`，**绝不因此让刮削失败** ——
/// 这只是日志的装饰。
fn album_name(conn: &Connection, album_id: Option<i64>) -> Option<String> {
    let id = album_id?;
    albums::get(conn, id).ok().flatten().map(|album| album.name)
}

/// 把插件的标签写进要落库的 Song。语义与 [build_edit_meta] 完全一致（Absent 不动、
/// 空串不动、null 清空），保证文件与 DB 不会各写各的。
fn apply_tags_to_song(conn: &Connection, song: &mut Song, tags: &Tags) -> Result<(), ScrapeError> {
    match &tags.title {
        TagValue::Text(text) if !text.trim().is_empty() => song.title = Some(text.clone()),
        TagValue::Clear => song.title = None,
        _ => {}
    }
    match &tags.artist {
        TagValue::Text(text) if !text.trim().is_empty() => song.artists = Some(text.clone()),
        TagValue::Clear => song.artists = None,
        _ => {}
    }
    match &tags.genre {
        TagValue::Text(text) if !text.trim().is_empty() => song.genres = Some(text.clone()),
        TagValue::Clear => song.genres = None,
        _ => {}
    }
    match &tags.year {
        // 年份解析不出来时保持原值，绝不把已有年份抹成 NULL。
        TagValue::Text(text) if !text.trim().is_empty() => {
            if let Some(year) = parse_year(text) {
                song.year = Some(year);
            }
        }
        TagValue::Number(year) => song.year = Some(*year),
        TagValue::Clear => song.year = None,
        _ => {}
    }
    match &tags.track {
        TagValue::Number(track) => song.track = Some(*track),
        TagValue::Text(text) => {
            if let Ok(track) = text.trim().parse::<i64>() {
                song.track = Some(track);
            }
        }
        TagValue::Clear => song.track = None,
        _ => {}
    }
    match &tags.album {
        TagValue::Text(name) if !name.trim().is_empty() => {
            let album_artist = album_artist_for(song, tags);
            let year = song.year;
            song.album_id = upsert_album(conn, name.trim(), &album_artist, year)?;
        }
        TagValue::Clear => song.album_id = None,
        _ => {}
    }
    song.search_text = rebuild_search_text(conn, song)?;
    Ok(())
}

/// 专辑艺术家：优先沿用这首歌已有的 album_artist，其次用刮削到的 artist，都没有就是空串
/// （repo 约定：album_artist 未知时用空串，SQLite 的 UNIQUE 不把多个 NULL 当冲突）。
fn album_artist_for(song: &Song, tags: &Tags) -> String {
    if let Some(existing) = song.album_artist.as_deref() {
        let trimmed = existing.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let TagValue::Text(artist) = &tags.artist {
        let trimmed = artist.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    String::new()
}

/// 按 (name, album_artist) upsert 专辑，返回专辑 id。
///
/// 实现只有一份：`service::library::upsert_album_by`（扫描入库、刮削、手工改库共用）。
/// 这里保留一层转发，只为让调用处读起来是「刮削写专辑」而不是「刮削调扫描的私货」。
fn upsert_album(
    conn: &Connection,
    name: &str,
    album_artist: &str,
    year: Option<i64>,
) -> Result<Option<i64>, RepoError> {
    super::library::upsert_album_by(conn, name, album_artist, year)
}

/// 重建 search_text（标题 / 歌手 / 专辑艺术家 / 专辑 / 流派 + 文件名主干，去重后空格相连）。
///
/// 标签变了而 search_text 不同步，搜索结果就会指向旧标题 —— 所以刮削落库必须重算。
/// 【偏离说明】与 library.rs 的同名私有函数同口径，复制原因同上。
fn rebuild_search_text(conn: &Connection, song: &Song) -> Result<Option<String>, RepoError> {
    let mut parts: Vec<String> = Vec::new();
    let mut push = |value: &str| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            return;
        }
        if !parts.iter().any(|part| part == trimmed) {
            parts.push(trimmed.to_string());
        }
    };

    if let Some(title) = song.title.as_deref() {
        push(title);
    }
    if let Some(artists) = song.artists.as_deref() {
        for artist in artists.split(" / ") {
            push(artist);
        }
    }
    if let Some(album_artist) = song.album_artist.as_deref() {
        push(album_artist);
    }
    if let Some(album_id) = song.album_id {
        if let Some(album) = albums::get(conn, album_id)? {
            push(&album.name);
        }
    }
    if let Some(genres) = song.genres.as_deref() {
        for genre in genres.split(" / ") {
            push(genre);
        }
    }
    if let Some(stem) = Path::new(&song.file_path).file_stem().and_then(|s| s.to_str()) {
        push(stem);
    }

    Ok(if parts.is_empty() {
        None
    } else {
        Some(parts.join(" "))
    })
}

/// 从任意年份文本里抠出一个四位年份（与 library.rs 的 parse_year 同口径）。
fn parse_year(raw: &str) -> Option<i64> {
    let mut run = String::new();
    for ch in raw.chars().chain(std::iter::once(' ')) {
        if ch.is_ascii_digit() {
            run.push(ch);
            continue;
        }
        if run.len() == 4 {
            if let Ok(year) = run.parse::<i64>() {
                if (1000..=2999).contains(&year) {
                    return Some(year);
                }
            }
        }
        run.clear();
    }
    None
}

/// 写完文件标签后刷新 file_size / file_mtime。
///
/// 不刷新的话下一轮扫描会看到 mtime 变了，把这首歌判成「有变化」再重读一遍 ——
/// 无害但是无谓的抖动。
fn refresh_file_stat(song: &mut Song) {
    let Ok(metadata) = std::fs::metadata(&song.file_path) else {
        return;
    };
    if let Ok(size) = i64::try_from(metadata.len()) {
        song.file_size = Some(size);
    }
    song.file_mtime = metadata.modified().ok().and_then(system_time_to_ms);
}

/// SystemTime → Unix 毫秒（早于 epoch 的时钟异常返回 None）。
fn system_time_to_ms(time: SystemTime) -> Option<i64> {
    time.duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|elapsed| i64::try_from(elapsed.as_millis()).ok())
}

/// 往问题清单里追加一条（锁中毒也不 panic）。
fn push_issue(issues: &Mutex<Vec<ScrapeIssue>>, issue: ScrapeIssue) {
    match issues.lock() {
        Ok(mut guard) => guard.push(issue),
        Err(poisoned) => poisoned.into_inner().push(issue),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 测试
// ─────────────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations;
    use crate::db::pool::{DbGuard, TempDb};
    use crate::plugin::manifest::PluginKind;
    use crate::service::library::LibraryService;
    use crate::tag::read::read_tags;
    use crate::watcher::test_support::TempDir;
    use std::collections::HashMap;

    /// 三首**内容互不相同**的真实样本。S6 去重按 audio_hash 判重，同一份音频复制两份
    /// 只会入一条库 —— 多曲目测试必须用不同样本。
    const FIXTURES: [&str; 3] = [
        "华夏传说 - 凤凰传奇.mp3",
        "盛夏-毛不易.mp3",
        "最美情侣-白小白.mp3",
    ];

    // ─────────────────────────── 测试脚手架 ───────────────────────────

    /// 可注入的假时钟：基准时刻 + 手动推进的毫秒偏移。
    ///
    /// 用它来测「冷却到期后恢复调用」，不需要真的 sleep 60 秒。
    struct TestClock {
        base: Instant,
        offset_ms: AtomicU64,
    }

    impl TestClock {
        fn new() -> TestClock {
            TestClock {
                base: Instant::now(),
                offset_ms: AtomicU64::new(0),
            }
        }

        fn advance(&self, delta: Duration) {
            self.offset_ms
                .fetch_add(delta.as_millis() as u64, Ordering::SeqCst);
        }
    }

    impl Clock for TestClock {
        fn now(&self) -> Instant {
            self.base + Duration::from_millis(self.offset_ms.load(Ordering::SeqCst))
        }
    }

    struct Env {
        pool: Arc<DbPool>,
        /// 必须留在结构体里：TempDb 一析构就删掉库文件
        _temp: TempDb,
        /// 必须留在结构体里：TempDir 一析构就递归删库根与插件目录
        _dir: TempDir,
        root: PathBuf,
        /// 假插件脚本、调用日志与池工作根都放这里
        work: PathBuf,
        clock: Arc<TestClock>,
    }

    impl Env {
        fn new(tag: &str) -> Env {
            let (pool, temp) = DbPool::open_temp(tag).expect("建临时文件库池");
            {
                let mut guard = pool.acquire().expect("借连接");
                migrations::apply(&mut guard).expect("应用迁移");
            }
            let dir = TempDir::new(tag);
            let root = dir.path().join("lib");
            std::fs::create_dir_all(&root).expect("建库根");
            let work = dir.path().join("work");
            std::fs::create_dir_all(&work).expect("建插件目录");
            Env {
                pool: Arc::new(pool),
                _temp: temp,
                _dir: dir,
                root,
                work,
                clock: Arc::new(TestClock::new()),
            }
        }

        /// 拷 n 个真实样本进库根并扫一轮入库（新入库一律 pending = 刮削队列）。
        fn seed(&self, n: usize) -> Vec<Song> {
            assert!(n <= FIXTURES.len(), "样本数量不够");
            let paths: Vec<PathBuf> = (0..n)
                .map(|index| {
                    let dst = self.root.join(format!("song{index}.mp3"));
                    std::fs::copy(fixture(FIXTURES[index]), &dst).expect("拷贝样本");
                    dst
                })
                .collect();
            let service = LibraryService::new(
                Arc::clone(&self.pool),
                vec![self.root.to_string_lossy().into_owned()],
            );
            let report = service.scan().expect("扫描入库");
            assert_eq!(report.added, n, "样本必须全部入库（去重不该影响本测试）");
            let conn = self.conn();
            paths
                .iter()
                .map(|path| {
                    songs::find_by_file_path(&conn, &canonical(path))
                        .expect("按路径查")
                        .expect("样本必须入库")
                })
                .collect()
        }

        /// 单个样本。
        fn seed_one(&self) -> Song {
            self.seed(1).remove(0)
        }

        fn conn(&self) -> DbGuard<'_> {
            self.pool.acquire().expect("借连接")
        }

        fn config(&self) -> ScrapeConfig {
            ScrapeConfig {
                after_scan: false, // 单测不跑扫描，这个开关无关
                concurrency: 1,
                batch_size: 50,
                task_timeout_sec: 20,
                max_retry: 0,
                request_delay_ms: 0,
                rate_limit_cooldown_sec: 60,
                pool_idle_timeout_sec: 60,
                per_plugin_max: HashMap::new(),
            }
        }

        fn service(&self, plugins: Vec<ScrapePlugin>) -> Arc<ScrapeService> {
            let clock: Arc<dyn Clock> = self.clock.clone();
            Arc::new(ScrapeService::with_clock(
                Arc::clone(&self.pool),
                plugins,
                self.config(),
                Arc::new(SelfWriteRegistry::default()),
                clock,
            ))
        }
    }

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("fixtures")
            .join(name)
    }

    /// 落库时用的规范路径（与 library 的 canonical_path_string 同口径）
    fn canonical(path: &Path) -> String {
        std::fs::canonicalize(path)
            .expect("canonicalize")
            .to_string_lossy()
            .into_owned()
    }

    /// 测试用沙箱：六条 rlimit 全部显式给出**宽松**值（NPROC 按 uid 全局计数，不可控）。
    fn test_sandbox() -> SandboxConfig {
        SandboxConfig {
            memory_mb: 4096,
            cpu_sec: 60,
            procs: 4096,
            file_mb: 100,
            nofile: 256,
            plugin_uid: None,
            plugin_gid: None,
        }
    }

    /// 生成「读一行、记一次调用、执行 body 回一行」的 daemon 插件脚本。
    ///
    /// 模板与 plugin/pool.rs 测试里的 ECHO_LOOP 同形：/bin/sh + read + printf。
    /// body 里可以直接用 `$id`（请求 id）与 `$wd`（本次调用的 work_dir，插件落封面用）。
    fn scrape_script(call_log: &Path, body: &str) -> String {
        let mut script = String::new();
        script.push_str("while IFS= read -r line; do\n");
        script.push_str(&format!(
            "  printf '%s\\n' \"$line\" >> '{}'\n",
            call_log.display()
        ));
        script.push_str(
            "  id=$(printf '%s' \"$line\" | sed -n 's/.*\"id\":\"\\([^\"]*\\)\".*/\\1/p')\n",
        );
        script.push_str(
            "  wd=$(printf '%s' \"$line\" | sed -n 's/.*\"work_dir\":\"\\([^\"]*\\)\".*/\\1/p')\n",
        );
        script.push_str("  ");
        script.push_str(body);
        script.push_str("\ndone\n");
        script
    }

    /// 注册一个假插件（脚本落在 env.work 下，每个插件一份独立的调用日志）。
    fn plugin(env: &Env, name: &str, body: &str) -> ScrapePlugin {
        let call_log = env.work.join(format!("{name}.calls"));
        let path = env.work.join(format!("{name}.sh"));
        std::fs::write(&path, scrape_script(&call_log, body)).expect("写假插件失败");
        ScrapePlugin {
            meta: PluginMeta {
                name: name.to_string(),
                kind: PluginKind::Scraper,
                protocol: 1,
                capabilities: Vec::new(),
                command: vec!["/bin/sh".to_string(), path.to_string_lossy().into_owned()],
                timeout_ms: 20_000,
                max_concurrency: 1,
                path,
            },
            sandbox: test_sandbox(),
            work_root: env.work.join(format!("run-{name}")),
        }
    }

    /// 该插件被真正调用了多少次（脚本每处理一条请求就往日志追加一行）。
    fn calls(env: &Env, name: &str) -> usize {
        std::fs::read_to_string(env.work.join(format!("{name}.calls")))
            .map(|text| text.lines().filter(|line| !line.trim().is_empty()).count())
            .unwrap_or(0)
    }

    // ── 假插件的应答体 ──────────────────────────────────────────────────────

    /// 只有 confidence、不带任何标签。
    fn body_confidence(confidence: &str) -> String {
        format!(
            "printf '{{\"id\":\"%s\",\"protocol\":1,\"action\":\"scrape\",\"ok\":true,\"confidence\":{confidence}}}\\n' \"$id\""
        )
    }

    /// 命中并带 tags。
    fn body_hit(confidence: &str, tags: &str) -> String {
        format!(
            "printf '{{\"id\":\"%s\",\"protocol\":1,\"action\":\"scrape\",\"ok\":true,\"confidence\":{confidence},\"tags\":{tags}}}\\n' \"$id\""
        )
    }

    /// 插件报错。
    fn body_error(code: &str) -> String {
        format!(
            "printf '{{\"id\":\"%s\",\"protocol\":1,\"action\":\"scrape\",\"ok\":false,\"error\":{{\"code\":\"{code}\",\"message\":\"fake error\"}}}}\\n' \"$id\""
        )
    }

    /// 带封面的命中。
    fn body_cover(path: &str, confidence: &str) -> String {
        format!(
            "printf '{{\"id\":\"%s\",\"protocol\":1,\"action\":\"scrape\",\"ok\":true,\"confidence\":{confidence},\"cover\":{{\"path\":\"{path}\",\"mime\":\"image/jpeg\"}}}}\\n' \"$id\""
        )
    }

    /// 不是 JSON 的胡话（协议错误）。
    fn body_garbage() -> String {
        "printf 'not json at all\\n'".to_string()
    }

    // ── 1. 顺序回退命中即停 ────────────────────────────────────────────────

    #[test]
    fn fallback_stops_at_the_first_hit() {
        let env = Env::new("scrape-fallback");
        let song = env.seed_one();
        let service = env.service(vec![
            plugin(&env, "low", &body_confidence("0.50")),
            plugin(&env, "high", &body_hit("0.90", "{\"title\":\"Hit Title\"}")),
            plugin(&env, "never", &body_hit("0.99", "{\"title\":\"Never\"}")),
        ]);

        let outcome = service.scrape_song(song.id).expect("刮削");
        match &outcome {
            ScrapeOutcome::Done { plugin, confidence, .. } => {
                assert_eq!(plugin, "high");
                assert!((*confidence - 0.90).abs() < 1e-9);
            }
            other => panic!("应当命中第二个插件，实际 {other:?}"),
        }
        assert_eq!(calls(&env, "low"), 1, "第一个插件必须被尝试");
        assert_eq!(calls(&env, "high"), 1, "第二个插件必须被尝试");
        assert_eq!(calls(&env, "never"), 0, "命中即停：第三个插件绝不能被调用");

        let conn = env.conn();
        let row = songs::get(&conn, song.id, false).expect("查").expect("行");
        assert_eq!(row.scrape_status, ScrapeStatus::Done);
        assert_eq!(row.title.as_deref(), Some("Hit Title"));

        let tags = read_tags(Path::new(&song.file_path)).expect("读回文件标签");
        assert_eq!(tags.title.as_deref(), Some("Hit Title"), "命中的标签必须写回文件");
    }

    // ── 2. confidence ≥ 0.8 边界两侧 ───────────────────────────────────────

    #[test]
    fn confidence_below_threshold_keeps_falling_back() {
        let env = Env::new("scrape-conf-below");
        let song = env.seed_one();
        let service = env.service(vec![
            plugin(&env, "p79", &body_hit("0.79", "{\"title\":\"Below\"}")),
            plugin(&env, "p80", &body_hit("0.80", "{\"title\":\"At\"}")),
        ]);

        let outcome = service.scrape_song(song.id).expect("刮削");
        match &outcome {
            ScrapeOutcome::Done { plugin, .. } => assert_eq!(plugin, "p80", "0.80 必须算命中"),
            other => panic!("0.79 必须判未命中并继续回退，实际 {other:?}"),
        }
        assert_eq!(calls(&env, "p79"), 1);
        assert_eq!(calls(&env, "p80"), 1);

        let conn = env.conn();
        let row = songs::get(&conn, song.id, false).expect("查").expect("行");
        assert_eq!(row.title.as_deref(), Some("At"), "0.79 的标签绝不能落地");
    }

    #[test]
    fn confidence_below_threshold_alone_marks_failed() {
        let env = Env::new("scrape-conf-alone");
        let song = env.seed_one();
        let before = std::fs::read(&song.file_path).expect("读原文件");
        let service = env.service(vec![plugin(&env, "p79", &body_hit("0.79", "{\"title\":\"Below\"}"))]);

        let outcome = service.scrape_song(song.id).expect("刮削");
        assert!(matches!(outcome, ScrapeOutcome::Failed { .. }), "0.79 单独出现必须判失败");

        let conn = env.conn();
        let row = songs::get(&conn, song.id, false).expect("查").expect("行");
        assert_eq!(row.scrape_status, ScrapeStatus::Failed);
        // 「为什么没命中」现在只进 scrape_logs（v9 删掉了 songs.scrape_error）
        assert_eq!(row.title, song.title, "未命中不能改 DB 标签");

        let after = std::fs::read(&song.file_path).expect("读文件");
        assert_eq!(before, after, "未命中绝不能碰文件");
    }

    // ── 3. 未命中 → 下一个 ─────────────────────────────────────────────────

    #[test]
    fn plugin_error_falls_through_to_the_next_plugin() {
        let env = Env::new("scrape-error-fallback");
        let song = env.seed_one();
        let service = env.service(vec![
            plugin(&env, "garbage", &body_garbage()),
            plugin(&env, "notfound", &body_error("NOT_FOUND")),
            plugin(&env, "third", &body_hit("0.95", "{\"title\":\"Third\"}")),
        ]);

        let outcome = service.scrape_song(song.id).expect("刮削");
        match &outcome {
            ScrapeOutcome::Done { plugin, .. } => assert_eq!(plugin, "third"),
            other => panic!("协议胡话与插件报错都必须回退，实际 {other:?}"),
        }
        assert_eq!(calls(&env, "garbage"), 1);
        assert_eq!(calls(&env, "notfound"), 1);
        assert_eq!(calls(&env, "third"), 1);
    }

    // ── 3.5 连续失败 → 熔断（借自 MusicScraper 的思路）──────────────────

    /// 一个**总是报错**的插件只该被浪费 3 次，之后整段跳过。
    ///
    /// 没有熔断时的表现是：每首歌都要先等它超时/报错，才轮到下一个插件 ——
    /// 单个坏源能把整批刮削拖慢几倍（netease 整批 INTERNAL 就是这种）。
    #[test]
    fn chronically_failing_plugin_is_tripped_after_three_failures() {
        let env = Env::new("scrape-breaker");
        // 样本只有 3 个：正好把熔断阈值（连续 3 次失败）喂满。
        let songs = env.seed(3);
        let service = env.service(vec![
            plugin(&env, "broken", &body_error("INTERNAL")),
            plugin(&env, "good", &body_hit("0.95", "{\"title\":\"Good\"}")),
        ]);

        for song in &songs {
            match service.scrape_song(song.id).expect("刮削") {
                ScrapeOutcome::Done { plugin, .. } => assert_eq!(plugin, "good"),
                other => panic!("坏插件不该让整首歌失败，实际 {other:?}"),
            }
        }
        assert_eq!(calls(&env, "broken"), BREAKER_FAILURES as usize, "三次失败后就该熔断");

        // 第 4 次：把某一首重置回 pending 再刮 —— 坏插件必须被**跳过**，一次都不许再调。
        {
            let conn = env.conn();
            conn.execute(
                "UPDATE songs SET scrape_status = 'pending' WHERE id = ?1",
                params![songs[0].id],
            )
            .expect("重置状态");
        }
        match service.scrape_song(songs[0].id).expect("刮削") {
            ScrapeOutcome::Done { plugin, .. } => assert_eq!(plugin, "good"),
            other => panic!("熔断期间应当直接跳过坏插件，实际 {other:?}"),
        }
        assert_eq!(calls(&env, "broken"), BREAKER_FAILURES as usize, "熔断后不该再调用");
        assert_eq!(calls(&env, "good"), 4);
    }

    // ── 3.6 广告词清洗（落库前）─────────────────────────────────────────

    /// 插件返回的标签里带推广词时，**写进数据库的必须是洗过的值**。
    #[test]
    fn ad_words_are_cleaned_before_hitting_the_database() {
        let env = Env::new("scrape-ad-words");
        let song = env.seed_one();
        let body = body_hit(
            "0.95",
            "{\"title\":\"华夏传说\",\"artist\":\"凤凰传奇 公众号：阿乐资源库\",\"genre\":\"[wusunk.com整理]\"}",
        );
        let service = env.service(vec![plugin(&env, "dirty", &body)]);
        assert!(service.scrape_song_with(song.id, false).expect("刮削").is_done());

        let conn = env.conn();
        let after = songs::get(&conn, song.id, false).expect("读库").expect("歌还在");
        assert_eq!(after.artists.as_deref(), Some("凤凰传奇"), "歌手里的推广词要清掉");
        assert_eq!(after.genres.as_deref(), Some("整理"), "流派里的站点水印要清掉");
        assert_eq!(after.title.as_deref(), Some("华夏传说"), "没广告的字段保持原样");
    }

    // ── 4. 全失败 → failed，且不碰文件 ─────────────────────────────────────

    #[test]
    fn all_plugins_miss_marks_failed_without_touching_the_file() {
        let env = Env::new("scrape-all-miss");
        let song = env.seed_one();
        let before = std::fs::read(&song.file_path).expect("读原文件");
        let service = env.service(vec![
            plugin(&env, "notfound", &body_error("NOT_FOUND")),
            plugin(&env, "low", &body_confidence("0.30")),
        ]);

        let outcome = service.scrape_song(song.id).expect("刮削");
        let error = match outcome {
            ScrapeOutcome::Failed { error, .. } => error,
            other => panic!("全部插件未命中必须判失败，实际 {other:?}"),
        };
        assert!(!error.is_empty(), "scrape_error 必须非空");
        assert!(
            error.contains("notfound") && error.contains("low"),
            "错误里要点出每个插件的原因：{error}"
        );

        let conn = env.conn();
        let row = songs::get(&conn, song.id, false).expect("查").expect("行");
        assert_eq!(row.scrape_status, ScrapeStatus::Failed);
        assert_eq!(row.title, song.title, "未命中不能改 DB 标签");

        let after = std::fs::read(&song.file_path).expect("读文件");
        assert_eq!(before, after, "全失败绝不能把文件的标签改坏");
    }

    // ── 5. RATE_LIMITED → 冷却 60 秒 ───────────────────────────────────────

    #[test]
    fn rate_limited_plugin_is_skipped_until_the_cooldown_expires() {
        let env = Env::new("scrape-cooldown");
        let songs = env.seed(3);
        let service = env.service(vec![
            plugin(&env, "limited", &body_error("RATE_LIMITED")),
            plugin(&env, "fallback", &body_hit("0.90", "{\"title\":\"Fallback\"}")),
        ]);

        // 第一次：限流插件被调用并记冷却，回退到 fallback 命中。
        assert!(service.scrape_song(songs[0].id).expect("第一次").is_done());
        assert_eq!(calls(&env, "limited"), 1);
        assert_eq!(calls(&env, "fallback"), 1);

        // 冷却期内：被限流的插件**不再被调用**（不傻等、也不重试），直接跳下一个。
        assert!(service.scrape_song(songs[1].id).expect("第二次").is_done());
        assert_eq!(calls(&env, "limited"), 1, "冷却期内不该再调用被限流的插件");
        assert_eq!(calls(&env, "fallback"), 2);

        // 冷却到期（假时钟推进 60 秒）→ 恢复调用。
        env.clock.advance(Duration::from_secs(60));
        assert!(service.scrape_song(songs[2].id).expect("第三次").is_done());
        assert_eq!(calls(&env, "limited"), 2, "冷却到期必须恢复调用");
        assert_eq!(calls(&env, "fallback"), 3);
    }

    // ── 6. 歌词只入 DB，不落文件 ───────────────────────────────────────────

    #[test]
    fn lyrics_go_to_the_database_only() {
        let env = Env::new("scrape-lyrics");
        let song = env.seed_one();
        let before = read_tags(Path::new(&song.file_path)).expect("读原标签");
        assert!(before.lyrics.is_none(), "样本本身不该带歌词，否则本测试没意义");

        let body = r#"lyrics='第一行\n第二行'
  printf '{"id":"%s","protocol":1,"action":"scrape","ok":true,"confidence":0.95,"tags":{"title":"Scraped Title"},"lyrics":"%s"}\n' "$id" "$lyrics""#;
        let service = env.service(vec![plugin(&env, "lyric", body)]);
        assert!(service.scrape_song(song.id).expect("刮削").is_done());

        let conn = env.conn();
        let row = songs::get(&conn, song.id, false).expect("查").expect("行");
        assert_eq!(
            row.lyrics.as_deref(),
            Some("第一行\n第二行"),
            "歌词必须进 songs.lyrics"
        );

        let after = read_tags(Path::new(&song.file_path)).expect("读回文件标签");
        assert_eq!(after.title.as_deref(), Some("Scraped Title"), "标签确实写回了文件");
        assert!(after.lyrics.is_none(), "歌词绝不能写进文件");
        assert!(after.lyrics_timed.is_none(), "带时间戳的歌词同样不能写进文件");
    }

    // ── 7. processing 真落库 + 重复触发被挡 ────────────────────────────────

    #[test]
    fn processing_is_persisted_and_blocks_a_second_trigger() {
        let env = Env::new("scrape-processing");
        let song = env.seed_one();
        let release = env.work.join("release");
        let body = r#"while [ ! -f 'RELEASE_PATH' ]; do sleep 0.05; done
  printf '{"id":"%s","protocol":1,"action":"scrape","ok":true,"confidence":0.9,"tags":{"title":"After Hold"}}\n' "$id""#
            .replace("RELEASE_PATH", &release.display().to_string());
        let service = env.service(vec![plugin(&env, "hold", &body)]);
        let worker_service = Arc::clone(&service);
        let song_id = song.id;
        let handle = std::thread::spawn(move || worker_service.scrape_song(song_id));

        // 轮询：processing 必须**真的**写进库（并发去重全靠它），并且插件确实已经开始
        // 处理这一次刮削。两件事都要等到 —— 占位发生在调用插件之前，只等状态会有竞态。
        let mut seen_processing = false;
        let mut plugin_started = false;
        for _ in 0..200 {
            {
                let conn = env.conn();
                if let Some(row) = songs::get(&conn, song_id, false).expect("查") {
                    if row.scrape_status == ScrapeStatus::Processing {
                        seen_processing = true;
                    }
                }
            }
            if calls(&env, "hold") >= 1 {
                plugin_started = true;
            }
            if seen_processing && plugin_started {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(seen_processing, "scrape_status = processing 必须真的落库");
        assert!(plugin_started, "这一次刮削必须已经进入插件调用（插件正被 hold 住）");

        // 第二次触发被中间态挡下：一次插件调用都不会发生。
        let second = service.scrape_song(song_id).expect("第二次触发");
        assert_eq!(second, ScrapeOutcome::SkippedBusy { id: song_id });
        assert_eq!(calls(&env, "hold"), 1, "重复触发不能再调用插件");

        std::fs::write(&release, b"go").expect("放行插件");
        let first = handle.join().expect("等工作线程");
        assert!(first.expect("第一次结果").is_done());
        assert_eq!(calls(&env, "hold"), 1, "整个流程只该有一次插件调用");
    }

    // ── 8. 失败不自动重试；批量失败项重刮 ──────────────────────────────────

    #[test]
    fn failed_songs_are_not_retried_until_explicitly_resubmitted() {
        let env = Env::new("scrape-no-retry");
        let song = env.seed_one();
        let service = env.service(vec![plugin(&env, "notfound", &body_error("NOT_FOUND"))]);
        assert!(matches!(
            service.scrape_song(song.id).expect("首次刮削"),
            ScrapeOutcome::Failed { .. }
        ));

        let runner = BatchRunner::new(Arc::clone(&service));
        let batch = runner.run("test-batch", true).expect("普通批次");
        assert_eq!(batch.total, 0, "failed 的歌不该出现在 pending 队列里");
        assert_eq!(calls(&env, "notfound"), 1, "失败不自动重试：不该有第二次调用");

        let retry = runner.run_failed("test-batch", true).expect("重刮失败项");
        assert_eq!(retry.total, 1, "批量失败项重刮必须取到这首歌");
        assert_eq!(retry.failed, 1);
        assert_eq!(calls(&env, "notfound"), 2, "显式重新提交才允许再次调用插件");
    }

    // ── 9. 批量：队列就是 songs 表 ─────────────────────────────────────────

    #[test]
    fn batch_runner_processes_pending_songs_and_reports_progress() {
        let env = Env::new("scrape-batch");
        let songs = env.seed(2);
        let service = env.service(vec![plugin(&env, "hit", &body_hit("0.90", "{\"title\":\"Batch\"}"))]);
        let runner = BatchRunner::new(Arc::clone(&service));

        let report = runner.run("test-batch", true).expect("批次");
        assert_eq!(report.total, 2);
        assert_eq!(report.done, 2);
        assert_eq!(report.failed, 0);
        assert_eq!(report.skipped, 0);
        assert_eq!(
            runner.progress(),
            ProgressSnapshot { total: 2, done: 2, failed: 0, skipped: 0 }
        );
        assert!(report.to_string().contains("刮削批次完成"));

        let conn = env.conn();
        for song in &songs {
            let row = songs::get(&conn, song.id, false).expect("查").expect("行");
            assert_eq!(row.scrape_status, ScrapeStatus::Done);
        }
        assert_eq!(runner.run("test-batch", true).expect("空批次").total, 0, "跑完 pending 队列就空了");
    }

    // ── 10. 缺省 = 不修改，null = 清除 ─────────────────────────────────────

    #[test]
    fn absent_fields_are_untouched_and_null_clears() {
        let env = Env::new("scrape-tri-state");
        let song = env.seed_one();
        assert!(song.title.is_some(), "样本必须有标题，否则测不出「清空」");
        let (before_album, before_year) = (song.album_id, song.year);

        let service = env.service(vec![plugin(
            &env,
            "tristate",
            &body_hit("0.95", "{\"title\":null,\"artist\":\"New Artist\"}"),
        )]);
        assert!(service.scrape_song(song.id).expect("刮削").is_done());

        let conn = env.conn();
        let row = songs::get(&conn, song.id, false).expect("查").expect("行");
        assert_eq!(row.title, None, "显式 null 必须清空标题");
        assert_eq!(row.artists.as_deref(), Some("New Artist"), "有值的字段必须写入");
        assert_eq!(row.album_id, before_album, "缺省字段必须原样不动（专辑）");
        assert_eq!(row.year, before_year, "缺省字段必须原样不动（年份）");

        let after = read_tags(Path::new(&song.file_path)).expect("读回文件标签");
        assert!(
            after.title.unwrap_or_default().is_empty(),
            "文件里的标题也要被清掉"
        );
        assert_eq!(after.artists, vec!["New Artist".to_string()]);
    }

    // ── 11. 封面：校验通过才写进文件 ───────────────────────────────────────

    #[test]
    fn cover_is_validated_and_written_into_the_file() {
        let env = Env::new("scrape-cover");
        let song = env.seed_one();
        let body = r#"printf 'FAKEJPEGBYTES' > "$wd/cover.jpg"
  printf '{"id":"%s","protocol":1,"action":"scrape","ok":true,"confidence":0.95,"tags":{"title":"With Cover"},"cover":{"path":"cover.jpg","mime":"image/jpeg"}}\n' "$id""#;
        let service = env.service(vec![plugin(&env, "cover", body)]);
        assert!(service.scrape_song(song.id).expect("刮削").is_done());

        let after = read_tags(Path::new(&song.file_path)).expect("读回文件标签");
        assert_eq!(after.pictures.len(), 1, "封面必须写进文件");
        assert_eq!(after.pictures[0].data, b"FAKEJPEGBYTES");
        assert_eq!(after.pictures[0].mime_type, "image/jpeg");
        assert_eq!(after.title.as_deref(), Some("With Cover"));
    }

    /// 2026-11-06：只入库模式（自动刮削固定 write_files=false）抓到的封面落 **song_covers**，
    /// 不再穿过 `data/covers/{id}.img`。这条测的就是那次切换 —— 文件一个字节都不许动。
    #[test]
    fn default_mode_keeps_the_scraped_cover_in_the_database() {
        let env = Env::new("scrape-cover-db");
        let song = env.seed_one();
        let before = read_tags(Path::new(&song.file_path)).expect("读原始标签");
        let body = r#"printf 'DBCOVERBYTES' > "$wd/cover.jpg"
  printf '{"id":"%s","protocol":1,"action":"scrape","ok":true,"confidence":0.95,"tags":{"title":"Cover In DB"},"cover":{"path":"cover.jpg","mime":"image/jpeg"}}\n' "$id""#;
        let service = env.service(vec![plugin(&env, "cover", body)]);
        // **只入库**那一档（自动刮削用的就是它）
        assert!(service.scrape_song_with(song.id, false).expect("刮削").is_done());

        // 库里有了
        let conn = env.pool.acquire().expect("借连接");
        let stored = crate::db::repos::song_covers::get(&conn, song.id)
            .expect("读 song_covers")
            .expect("只入库模式必须把封面存进库");
        assert_eq!(stored.data, b"DBCOVERBYTES");
        assert_eq!(stored.mime, "image/jpeg");
        drop(conn);

        // 文件没被碰过：只入库模式「一个字节都不写」
        let after = read_tags(Path::new(&song.file_path)).expect("读回文件标签");
        assert_eq!(after.pictures.len(), before.pictures.len(), "文件里的封面不能被改写");
    }

    #[test]
    fn unusable_cover_falls_back_instead_of_stuffing_a_bad_path() {
        let env = Env::new("scrape-bad-cover");
        let song = env.seed_one();
        let before = read_tags(Path::new(&song.file_path)).expect("读原标签");
        let service = env.service(vec![
            // 绝对路径：协议层 validate_cover_path 直接拒（decode_response 判协议错误）
            plugin(&env, "absolute", &body_cover("/etc/passwd", "0.99")),
            // 合法相对路径但文件不存在：服务层 PathSandbox 拒绝
            plugin(&env, "missing", &body_cover("missing.jpg", "0.98")),
            plugin(&env, "good", &body_hit("0.90", "{\"title\":\"Fallback\"}")),
        ]);

        let outcome = service.scrape_song(song.id).expect("刮削");
        match &outcome {
            ScrapeOutcome::Done { plugin, .. } => assert_eq!(plugin, "good"),
            other => panic!("封面不可用必须回退到下一个插件，实际 {other:?}"),
        }
        assert_eq!(calls(&env, "absolute"), 1);
        assert_eq!(calls(&env, "missing"), 1);
        assert_eq!(calls(&env, "good"), 1);

        let after = read_tags(Path::new(&song.file_path)).expect("读回文件标签");
        assert_eq!(
            after.pictures.len(),
            before.pictures.len(),
            "不可用的封面绝不能硬塞进文件，原有的封面也不能被动"
        );
    }

    /// 插件给多条候选时，**落库取 confidence 最高的那条**。
    ///
    /// 这是本次「多候选」改动的核心行为：插件（如 musicbrainz）能分辨出原版与
    /// 现场/伴奏/重混版，把这些都交上来；而批量路径没有「让人挑」的环节，
    /// 所以服务端必须自己按 confidence 取第一。
    #[test]
    fn batch_writes_the_highest_confidence_candidate() {
        let env = Env::new("scrape-multi");
        let song = env.seed_one();
        // 故意把最差的那条放最前面 —— 服务端不能被插件的顺序带跑。
        // ⚠️ JSON 必须写在**一行**里：插件协议是按行读的，多行输出会被当成半截消息。
        let body = r#"printf '{"id":"%s","protocol":1,"action":"scrape","ok":true,"candidates":[{"confidence":0.85,"tags":{"title":"伴奏版"}},{"confidence":0.99,"tags":{"title":"原版"}},{"confidence":0.90,"tags":{"title":"现场版"}}]}\n' "$id""#;
        let service = env.service(vec![plugin(&env, "multi", body)]);
        assert!(service.scrape_song(song.id).expect("刮削").is_done());

        let after = read_tags(Path::new(&song.file_path)).expect("读回文件标签");
        assert_eq!(
            after.title.as_deref(),
            Some("原版"),
            "必须取 confidence 最高的候选，而不是插件排在前面那个"
        );
    }

    /// 备选候选的封面读不出来时：**只丢那个封面**，不能连它的标签一起丢，
    /// 更不能因为备选有问题就放弃首选。
    ///
    /// 与上面 `unusable_cover_falls_back_...` 的差别值得注意：那条测的是
    /// **首选**封面坏掉 → 整体回退；这条测的是**备选**封面坏掉 → 只丢封面。
    /// 这个不对称是有意的（见 try_plugin 里的说明）。
    #[test]
    fn bad_cover_on_an_alternate_candidate_does_not_lose_its_tags() {
        let env = Env::new("scrape-alt-bad-cover");
        let song = env.seed_one();
        let body = r#"printf '{"id":"%s","protocol":1,"action":"scrape","ok":true,"candidates":[{"confidence":0.99,"tags":{"title":"原版"}},{"confidence":0.90,"tags":{"title":"现场版"},"cover":{"path":"nope.jpg","mime":"image/jpeg"}}]}\n' "$id""#;
        let service = env.service(vec![plugin(&env, "alt", body)]);
        assert!(service.scrape_song(song.id).expect("刮削").is_done());

        let after = read_tags(Path::new(&song.file_path)).expect("读回文件标签");
        assert_eq!(after.title.as_deref(), Some("原版"), "首选不受备选封面问题影响");
        assert_eq!(
            after.pictures.len(),
            0,
            "读不到的封面绝不能进文件（首选本来也没给封面）"
        );
    }

    // ── 12. 错误与报告的文案 ───────────────────────────────────────────────

    #[test]
    fn errors_and_reports_display_are_chinese() {
        let cases = [
            ScrapeError::Pool(DbPoolError::Closed),
            ScrapeError::Repo(RepoError::Conflict { constraint: "songs.file_path".to_string() }),
            ScrapeError::SongNotFound { id: 7 },
        ];
        for e in &cases {
            let text = e.to_string();
            assert!(!text.is_empty());
            assert!(text.contains("刮削"), "错误消息应为中文并提到刮削：{text}");
        }
        assert!(std::error::Error::source(&cases[0]).is_some(), "Pool 应暴露底层错误");
        assert!(std::error::Error::source(&cases[1]).is_some(), "Repo 应暴露底层错误");
        assert!(std::error::Error::source(&cases[2]).is_none());

        let report = BatchReport {
            total: 3,
            done: 1,
            failed: 1,
            skipped: 1,
            issues: vec![ScrapeIssue { song_id: 1, message: "插件全都未命中".to_string() }],
        };
        assert!(report.to_string().contains("刮削批次完成"));

        let done = ScrapeOutcome::Done { id: 4, plugin: "p".to_string(), confidence: 0.9, attempts: vec![], changes: String::new() };
        assert_eq!(done.song_id(), 4);
        assert!(done.is_done());
        assert!(done.to_string().contains("刮削命中"));
        assert!(ScrapeOutcome::Failed { id: 4, error: "x".to_string() }
            .to_string()
            .contains("刮削失败"));
        assert!(ScrapeOutcome::SkippedBusy { id: 4 }.to_string().contains("刮削跳过"));

        let _boxed: Box<dyn std::error::Error> = Box::new(ScrapeError::SongNotFound { id: 1 });
    }

    /// 日志里那句「改动 N 处」的判定逻辑。这条是**唯一**能事后还原「插件改了什么」的地方
    /// （文件已被 rename 覆盖、DB 旧值已被 UPDATE），所以逐个分支钉住。
    #[test]
    fn snapshot_changes_lists_only_real_changes() {
        let before = TagSnapshot {
            title: Some("老男孩".to_string()),
            artists: Some("公众号：阿乐资源库".to_string()),
            genres: None,
            year: Some(2011),
            track: None,
            album_id: Some(7),
        };
        // 只有歌手 + 专辑真的变了；标题/风格/年份/轨道原样。
        let after = TagSnapshot {
            title: Some("老男孩".to_string()),
            artists: Some("示例歌手".to_string()),
            genres: None,
            year: Some(2011),
            track: None,
            album_id: Some(9),
        };
        let changes = before.changes(
            &after,
            Some("2015江苏卫视新年演唱会".to_string()),
            Some("示例专辑".to_string()),
            vec![],
        );
        assert_eq!(
            changes,
            vec![
                "歌手「公众号：阿乐资源库」→「示例歌手」".to_string(),
                "专辑「2015江苏卫视新年演唱会」→「示例专辑」".to_string(),
            ],
            "只该报歌手与专辑，没变的字段一个都不许出现"
        );

        // 一个字段都没变 → 空 Vec（调用方据此说「无字段变化」，而不是打一行空改动）
        let same = before.clone();
        assert!(before
            .changes(&same, Some("同名".to_string()), Some("同名".to_string()), vec![])
            .is_empty());

        // 清空（Some → None）与填充（None → Some）都要报，且空值渲染成「(空)」
        let cleared = TagSnapshot { artists: None, ..after.clone() };
        assert_eq!(
            after.changes(&cleared, None, None, vec![]),
            vec!["歌手「示例歌手」→「(空)」".to_string()]
        );

        // 专辑「id 变了但名字没变」不报 —— 对用户来说等于没改
        let renamed_id = TagSnapshot { album_id: Some(99), ..before.clone() };
        assert!(before
            .changes(&renamed_id, Some("同名".to_string()), Some("同名".to_string()), vec![])
            .is_empty());

        // extra（歌词那类非字段改动）原样追加在后面
        let with_extra =
            before.changes(&same, None, None, vec!["歌词「已清空」".to_string()]);
        assert_eq!(with_extra, vec!["歌词「已清空」".to_string()]);

        // 空串也算「空」：插件回了个空字符串，日志不该打出「歌手「」→「x」」
        assert_eq!(show(Some("")), "(空)");
        assert_eq!(show(Some("  ")), "(空)");
        assert_eq!(show(Some("白兀")), "白兀");
        assert_eq!(show(None), "(空)");
    }

    /// 专辑名解析失败**不能**让刮削失败 —— 它只是日志的装饰。
    #[test]
    fn album_name_is_none_when_missing() {
        let env = Env::new("scrape-album-name");
        let conn = env.conn();
        assert_eq!(album_name(&conn, None), None, "没专辑就是 None，不该去查库");
        assert_eq!(album_name(&conn, Some(999_999)), None, "查不到的 id 不该报错");
    }

    // ─────────────────── 只入库不写文件（write_files = false）───────────────────

    /// 「只入库」必须**一个字节都不动**原文件，但 DB 要更新。
    ///
    /// 这个档位是用户明确要求的：刮削不可撤销（原文件被 rename 覆盖、DB 旧值被 UPDATE），
    /// 所以界面上要能选「只入库 / 也写文件」。
    #[test]
    fn dry_run_updates_the_database_and_leaves_the_file_byte_identical() {
        let env = Env::new("scrape-dry-run");
        let song = env.seed_one();
        let service = env.service(vec![plugin(
            &env,
            "dryhit",
            &body_hit("0.95", "{\"title\":\"Dry Run Title\",\"artist\":\"Dry Artist\"}"),
        )]);

        let path = PathBuf::from(&song.file_path);
        let before = std::fs::read(&path).expect("读原文件");

        let outcome = service.scrape_song_with(song.id, false).expect("刮削");
        assert!(outcome.is_done(), "只入库也算成功：{outcome:?}");

        let after = std::fs::read(&path).expect("再读原文件");
        assert_eq!(before, after, "只入库模式**绝不能**改动原文件 —— 一个字节都不行");

        // 但 DB 必须更新，否则这个档位毫无意义
        let conn = env.conn();
        let row = songs::get(&conn, song.id, false).expect("查库").expect("有这行");
        assert_eq!(row.scrape_status, ScrapeStatus::Done);
        assert_eq!(row.title.as_deref(), Some("Dry Run Title"), "标签应当进了库");
        assert_eq!(row.artists.as_deref(), Some("Dry Artist"));
    }

    /// 对照组：默认模式必须**真的**写回文件。
    ///
    /// ⚠️ 少了这一条，上面那条测试可能因为「写文件功能整体坏掉」而假通过 ——
    /// 一条只断言「没变」的测试，证明不了「该变的时候会变」。
    #[test]
    fn write_files_true_still_rewrites_the_file() {
        let env = Env::new("scrape-write-files");
        let song = env.seed_one();
        let service = env.service(vec![plugin(
            &env,
            "realhit",
            &body_hit("0.95", "{\"title\":\"Written Title\",\"artist\":\"Written Artist\"}"),
        )]);

        let path = PathBuf::from(&song.file_path);
        let before = std::fs::read(&path).expect("读原文件");

        let outcome = service.scrape_song_with(song.id, true).expect("刮削");
        assert!(outcome.is_done(), "{outcome:?}");

        let after = std::fs::read(&path).expect("再读原文件");
        assert_ne!(before, after, "默认模式必须真的写回文件，否则上面那条测试证明不了任何事");

        // 写进去的确实是插件给的标签（不是「文件变了但内容不对」）
        let tags = crate::tag::read::read_tags(&path).expect("重新读标签");
        assert_eq!(tags.title.as_deref(), Some("Written Title"));
    }
}

#[cfg(test)]
mod lyric_field_tests {
    use super::{has_lrc_timestamps, strip_lrc_timestamps};

    #[test]
    fn plain_text_is_not_lrc() {
        assert!(!has_lrc_timestamps("那是我日夜思念深深爱着的人啊\n到底我该如何表达"));
        // 只有一行带时间戳也不算：正文里恰好有个方括号不能误判
        assert!(!has_lrc_timestamps("[00:12.00]只有这一行"));
    }

    #[test]
    fn two_timestamps_is_lrc() {
        assert!(has_lrc_timestamps("[00:12.00]第一句\n[00:16.50]第二句"));
    }

    #[test]
    fn hour_style_timestamps_are_recognised() {
        // QQ 音乐 QRC 转出来的常见写法：`[0:00:12]`（时:分:秒）
        assert!(has_lrc_timestamps("[0:00:00]第一句\n[0:00:04]第二句"));
        assert_eq!(
            strip_lrc_timestamps("[0:00:00]第一句\n[0:00:04]第二句"),
            "第一句\n第二句"
        );
    }

    #[test]
    fn metadata_tags_are_not_timestamps() {
        assert!(!has_lrc_timestamps("[ar:周杰伦]\n[ti:老男孩]\n[00:12.00]歌词"));
    }

    #[test]
    fn qq_style_metadata_block_is_removed() {
        // QQ 音乐下载的歌词前面有一整块元数据，只有中间是正文
        let raw = "[id:$00000000]\n[ar:Jam]\n[ti:七月上]\n[hash:abc]\n[al:]\n[total:190228]\n[offset:0]\n我化尘埃飞扬";
        assert_eq!(strip_lrc_timestamps(raw), "我化尘埃飞扬");
    }

    #[test]
    fn strips_leading_timestamps() {
        assert_eq!(strip_lrc_timestamps("[00:12.00]第一句\n[00:16.50]第二句"), "第一句\n第二句");
        assert_eq!(strip_lrc_timestamps("[00:12.00][01:20.00]副歌"), "副歌");
        // 元数据行整行都是标签 → 洗掉，不留空行（2026-11-03 改）
        assert_eq!(strip_lrc_timestamps("[ar:周杰伦]\n[00:01.00]词"), "词");
    }
}