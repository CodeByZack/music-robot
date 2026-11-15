//! S2 · schema 版本表与升级路径。
//!
//! 为什么不能只靠 `CREATE TABLE IF NOT EXISTS`：schema 已经改过 3 轮，
//! `IF NOT EXISTS` 只能保证「表存在」，既不知道库里现在是第几版，也没法把
//! 「第 2 轮新增的列」补到「第 1 轮建出来的旧库」上。所以这里用一张版本表
//! [`VERSION_TABLE`] 加一个有序迁移列表：
//!
//!   * [`MIGRATIONS`] 是唯一事实来源，版本号严格递增；
//!   * [`apply`] 只跑「版本号大于当前已应用版本」的迁移，已是最新则纯空操作；
//!   * 每个迁移**单独一个事务**：DDL 与版本号写入要么一起成功、要么一起回滚，
//!     绝不会留下「表建了但版本没记」的半吊子状态；
//!   * [`validate`] 在 apply 前拦住重复 / 倒序的迁移列表。
//!
//! 迁移列表只增不改：**已经发布过的迁移，其 SQL 一个字都不能再动**，
//! 要改 schema 就追加一条新版本。
//!
//! ## 时间戳
//!
//! 版本表的 `applied_at` 与全部业务时间列同单位：**Unix 毫秒**（[`crate::db::now_unix_ms`]）。

use rusqlite::{params, Connection};

/// 版本表名（schema 自省与测试都会用到）
pub const VERSION_TABLE: &str = "schema_migrations";

/// 一个迁移步骤。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Migration {
    /// 版本号，从 1 开始严格递增
    pub version: i64,
    /// 迁移名，写进版本表，方便直接用 sqlite3 看历史
    pub name: &'static str,
    /// 该版本要执行的 SQL（可含多条语句）
    pub sql: &'static str,
}

/// 一条已经应用过的迁移。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppliedMigration {
    /// 版本号
    pub version: i64,
    /// 迁移名
    pub name: &'static str,
}

/// 一次 [`apply`] 的结果，供启动日志使用。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationReport {
    /// 执行前的版本
    pub from_version: i64,
    /// 执行后的目标版本
    pub to_version: i64,
    /// 本次真正执行的迁移（空 = 已经是最新）
    pub applied: Vec<AppliedMigration>,
}

impl MigrationReport {
    /// 本次是否真的改了 schema
    pub fn changed(&self) -> bool {
        !self.applied.is_empty()
    }
}

/// 「当前版本 / 目标版本」快照。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MigrationStatus {
    /// 库里已应用的版本（空库为 0）
    pub current: i64,
    /// 本程序支持的最高版本
    pub target: i64,
}

impl MigrationStatus {
    /// 库里是否已经是最新
    pub fn is_up_to_date(&self) -> bool {
        self.current >= self.target
    }

    /// 还差几个版本（当前比目标新时为 0）
    pub fn pending(&self) -> i64 {
        (self.target - self.current).max(0)
    }
}

/// 迁移相关错误。
#[derive(Debug)]
pub enum MigrationError {
    /// 底层 SQLite 错误
    Sqlite(rusqlite::Error),
    /// 迁移列表里出现重复版本号
    Duplicate {
        /// 出错条目在列表里的下标（从 0 开始）
        index: usize,
        /// 重复的版本号
        version: i64,
    },
    /// 迁移列表版本号不是严格递增
    NonIncreasing {
        /// 出错条目在列表里的下标（从 0 开始）
        index: usize,
        /// 上一条的版本号
        previous: i64,
        /// 本条的版本号
        version: i64,
    },
    /// 版本号必须 >= 1
    NonPositiveVersion {
        /// 出错条目在列表里的下标（从 0 开始）
        index: usize,
        /// 非法的版本号
        version: i64,
    },
    /// 库里的版本比本程序支持的还新（拿旧二进制去开新库）
    FutureSchema {
        /// 库里的版本
        current: i64,
        /// 本程序支持的最高版本
        supported: i64,
    },
}

impl std::fmt::Display for MigrationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MigrationError::Sqlite(e) => write!(f, "执行数据库迁移失败：{e}"),
            MigrationError::Duplicate { index, version } => {
                write!(f, "迁移列表下标 {index} 的版本号重复：{version}")
            }
            MigrationError::NonIncreasing { index, previous, version } => write!(
                f,
                "迁移列表版本号必须严格递增：下标 {index} 为 {version}，其上一条已经是 {previous}"
            ),
            MigrationError::NonPositiveVersion { index, version } => {
                write!(f, "迁移列表下标 {index} 的版本号必须 >= 1，实际为 {version}")
            }
            MigrationError::FutureSchema { current, supported } => write!(
                f,
                "数据库 schema 版本为 {current}，高于本程序支持的最高版本 {supported}：请升级程序，不要用旧版本打开新库"
            ),
        }
    }
}

impl std::error::Error for MigrationError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            MigrationError::Sqlite(e) => Some(e),
            _ => None,
        }
    }
}

impl From<rusqlite::Error> for MigrationError {
    fn from(e: rusqlite::Error) -> Self {
        MigrationError::Sqlite(e)
    }
}

/// 全部迁移，按版本号严格递增排列。
/// 每次刮削、每首歌一条记录（详情在 detail 这个 JSON 里）。
///
/// 为什么单独一张表而不是写在 songs 上：songs 只该有「当前状态」，
/// 「这一批每首歌发生了什么」是**历史**，两者生命周期不同。
/// 保留策略：只留最近 20 批（见 scrape::prune_logs）。
const MIGRATION_8_SCRAPE_LOGS: &str = r#"
CREATE TABLE scrape_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id    TEXT    NOT NULL,
    song_id     INTEGER NOT NULL,
    outcome     TEXT    NOT NULL,
    plugin      TEXT,
    confidence  REAL,
    elapsed_ms  INTEGER,
    detail      TEXT    NOT NULL,
    created_at  INTEGER NOT NULL
);
CREATE INDEX idx_scrape_logs_batch ON scrape_logs(batch_id);
CREATE INDEX idx_scrape_logs_song  ON scrape_logs(song_id);
"#;

/// 删掉 `songs.scrape_error`：它只写不读（列表接口刻意不暴露），
/// 而逐曲原因现在由 `scrape_logs` 承载 —— 两处真相迟早不一致。
const MIGRATION_9_DROP_SCRAPE_ERROR: &str = r#"
ALTER TABLE songs DROP COLUMN scrape_error;
"#;

/// 第 10 版迁移：**每首歌自己的封面**。
///
/// 之前封面只存在于「专辑表（按专辑共享）」和「音频文件内嵌」两处，改一首歌的封面
/// 只能写文件 —— 于是「保存到数据库」这条路对封面不存在，界面上只能灰着保存按钮。
/// 这张表补上那一格（见 `db::repos::song_covers` 的模块文档）。
/// 第 11 版迁移：**歌曲请求的下载候选**（2026-11-07）。
///
/// 一条请求可以有多条候选（多次尝试、多个源、不同版本）；每条候选对应 staging 目录里
/// 一个**已经刮好的文件**。人确认（approve）之前，曲库和 songs 表一个字节都不动 ——
/// 拒绝就是把文件删掉、行标 rejected。
/// 第 12 版迁移：**去掉「处理中」这一档**（2026-11-14）。
///
/// 请求只需要回答两个问题：还没解决（pending）、怎么解决的（done / rejected）。
/// 「正在处理」由**下载候选**（fetch_candidates.status = review）承载 —— 请求上再挂
/// 一个 processing 只会让状态和事实脱节（点「搜索下载」时它其实还是 pending）。
///
/// 表上的 CHECK 约束仍写着 processing，那是历史包袱；应用层不再写这个值，读取时也
/// 按 pending 处理（见 models::RequestStatus::parse）。
const MIGRATION_12_DROP_REQUEST_PROCESSING: &str = r#"
UPDATE song_requests SET status = 'pending' WHERE status = 'processing';
"#;

const MIGRATION_11_FETCH_CANDIDATES: &str = r#"
CREATE TABLE fetch_candidates (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id   INTEGER NOT NULL REFERENCES song_requests(id) ON DELETE CASCADE,
    provider     TEXT    NOT NULL,
    source_url   TEXT,
    title        TEXT,
    artist       TEXT,
    album        TEXT,
    duration_ms  INTEGER,
    bitrate_bps  INTEGER,
    format       TEXT,
    file_size    INTEGER,
    file_path    TEXT    NOT NULL,
    score        REAL    NOT NULL DEFAULT 0,
    status       TEXT    NOT NULL DEFAULT 'review'
                         CHECK (status IN ('review', 'approved', 'rejected', 'failed')),
    error        TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
);
CREATE INDEX idx_fetch_candidates_request ON fetch_candidates(request_id);
"#;

const MIGRATION_10_SONG_COVERS: &str = r#"
CREATE TABLE song_covers (
    song_id    INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
    data       BLOB    NOT NULL,
    mime       TEXT    NOT NULL,
    updated_at INTEGER NOT NULL
);
"#;

pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "initial_schema",
        sql: INITIAL_SCHEMA,
    },
    Migration {
        version: 2,
        name: "songs_soft_delete",
        sql: MIGRATION_2_SONGS_SOFT_DELETE,
    },
    Migration {
        version: 3,
        name: "songs_audio_hash_index",
        sql: MIGRATION_3_SONGS_AUDIO_HASH_INDEX,
    },
    Migration {
        version: 4,
        name: "songs_timed_lyrics",
        sql: MIGRATION_4_SONGS_TIMED_LYRICS,
    },
    Migration {
        version: 5,
        name: "server_settings",
        sql: MIGRATION_5_SERVER_SETTINGS,
    },
    Migration {
        version: 6,
        name: "drop_user_settings",
        sql: MIGRATION_6_DROP_USER_SETTINGS,
    },
    Migration {
        version: 7,
        name: "song_reports",
        sql: MIGRATION_7_SONG_REPORTS,
    },
    Migration {
        version: 8,
        name: "scrape_logs",
        sql: MIGRATION_8_SCRAPE_LOGS,
    },
    Migration {
        version: 9,
        name: "drop_scrape_error",
        sql: MIGRATION_9_DROP_SCRAPE_ERROR,
    },
    Migration {
        version: 10,
        name: "song_covers",
        sql: MIGRATION_10_SONG_COVERS,
    },
    Migration {
        version: 11,
        name: "fetch_candidates",
        sql: MIGRATION_11_FETCH_CANDIDATES,
    },
    Migration {
        version: 12,
        name: "drop_request_processing",
        sql: MIGRATION_12_DROP_REQUEST_PROCESSING,
    },
];

/// 第 1 版迁移：画布 ⑨ 的 10 张表 + 索引。
///
/// 设计约定（画布明确）：
///   * **不建 artists 表** —— 歌手名存 `songs.artists`，列表查询 GROUP BY 现算；
///   * **派生字段一律不落库** —— 例如 albums 不存 song_count，查询时 GROUP BY 现算；
///   * `albums` 的 UNIQUE(name, album_artist) 要生效，`album_artist` 必须 NOT NULL，
///     未知歌手统一写空串（SQLite 的 UNIQUE 不把多个 NULL 视为冲突）。
///
/// 外键动作：指向 `users` 的一律 CASCADE（删用户清干净其数据）；
/// `songs.album_id` / `song_requests.song_id` 用 SET NULL（删专辑/歌曲不该连带删歌单或需求）；
/// `playlist_items` / `request_votes` 用 CASCADE（画布明确）。
///
/// 这里刻意**不写 IF NOT EXISTS**：迁移只跑一次由版本表保证，
/// 一旦版本追踪失效，重跑会立刻报「table already exists」而不是被静默吞掉。
const INITIAL_SCHEMA: &str = r#"
-- ── 用户 ─────────────────────────────────────────────────────────────
CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL,
    password_hash TEXT    NOT NULL,
    role          TEXT    NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    created_at    INTEGER NOT NULL,
    last_login    INTEGER,
    UNIQUE (username)
);

-- ── 专辑（不存 song_count，查询时 GROUP BY 现算）─────────────────────
CREATE TABLE albums (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT    NOT NULL,
    album_artist TEXT    NOT NULL DEFAULT '',
    year         INTEGER,
    cover_data   BLOB,
    cover_mime   TEXT,
    updated_at   INTEGER NOT NULL,
    UNIQUE (name, album_artist)
);

-- ── 歌曲（核心表）────────────────────────────────────────────────────
CREATE TABLE songs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    file_path     TEXT    NOT NULL UNIQUE,
    album_id      INTEGER REFERENCES albums(id) ON DELETE SET NULL,
    title         TEXT,
    artists       TEXT,
    album_artist  TEXT,
    year          INTEGER,
    genres        TEXT,
    track         INTEGER,
    disc          INTEGER,
    duration_ms   INTEGER,
    bitrate_bps   INTEGER,
    format        TEXT,
    audio_hash    TEXT,
    file_size     INTEGER,
    file_mtime    INTEGER,
    search_text   TEXT,
    lyrics        TEXT,
    scrape_status TEXT    NOT NULL DEFAULT 'pending'
                          CHECK (scrape_status IN ('pending', 'processing', 'done', 'failed')),
    scrape_error  TEXT,
    scrape_at     INTEGER,
    added_at      INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_songs_format        ON songs(format);
CREATE INDEX idx_songs_artists       ON songs(artists);
CREATE INDEX idx_songs_album_id      ON songs(album_id);
CREATE INDEX idx_songs_added_at      ON songs(added_at);
CREATE INDEX idx_songs_scrape_status ON songs(scrape_status);

-- ── 歌单 ─────────────────────────────────────────────────────────────
CREATE TABLE playlists (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL,
    description TEXT,
    is_public   INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX idx_playlists_user ON playlists(user_id);

-- ── 歌单条目 ─────────────────────────────────────────────────────────
CREATE TABLE playlist_items (
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    song_id     INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    added_at    INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, song_id)
);
CREATE INDEX idx_playlist_items_song ON playlist_items(song_id);

-- ── 收藏 ─────────────────────────────────────────────────────────────
CREATE TABLE favorites (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, song_id)
);
CREATE INDEX idx_favorites_song ON favorites(song_id);

-- ── 播放历史 ─────────────────────────────────────────────────────────
CREATE TABLE play_history (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    song_id              INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    played_at            INTEGER NOT NULL,
    duration_listened_ms INTEGER
);
CREATE INDEX idx_play_history_user_time ON play_history(user_id, played_at);
CREATE INDEX idx_play_history_song      ON play_history(song_id);

-- ── 用户设置（断点续播 position_ms · 音量 · 播放模式）────────────────
CREATE TABLE user_settings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key     TEXT    NOT NULL,
    value   TEXT,
    PRIMARY KEY (user_id, key)
);

-- ── 点歌请求 ─────────────────────────────────────────────────────────
CREATE TABLE song_requests (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title         TEXT    NOT NULL,
    artist        TEXT,
    album         TEXT,
    note          TEXT,
    dedup_key     TEXT    NOT NULL,
    status        TEXT    NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending', 'processing', 'done', 'rejected')),
    reject_reason TEXT,
    song_id       INTEGER REFERENCES songs(id) ON DELETE SET NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);
-- dedup_key = normalize(title) + normalize(artist)：画布要求「命中已有则不新建」，
-- 用唯一索引在库层面兜底，避免并发点歌时插入两条相同请求。
CREATE UNIQUE INDEX idx_song_requests_dedup ON song_requests(dedup_key);
CREATE INDEX idx_song_requests_status ON song_requests(status);
CREATE INDEX idx_song_requests_song   ON song_requests(song_id);

-- ── 点歌投票 ─────────────────────────────────────────────────────────
CREATE TABLE request_votes (
    request_id INTEGER NOT NULL REFERENCES song_requests(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (request_id, user_id)
);
CREATE INDEX idx_request_votes_user ON request_votes(user_id);
"#;

/// 第 2 版迁移：给 songs 加**软删除标记**。
///
/// 画布区块 ③ 的流程规则写着「磁盘消失 → 标记删除」，且配套一条安全规则
/// 「扫描结果为空 / 根目录读取失败 → **绝不**触发标记删除」；但画布 ⑨ 的
/// songs 列清单里**漏了承载这个标记的列**。这里补上。
///
/// 为什么是软删除而不是真删：playlist_items.song_id、favorites.song_id、
/// play_history.song_id 都指向 songs。真删一行会按外键动作把用户的歌单条目、
/// 收藏、播放历史一并带走 —— 移动硬盘临时没挂载就会造成不可逆的用户数据损失。
/// 标记删除则「文件回来就复原」，代价只是查询要带 deleted_at IS NULL。
///
/// 语义：deleted_at 为 NULL = 在库；非 NULL = 该时刻发现磁盘上已不存在。
/// 用时间戳而不是布尔，是因为「什么时候消失的」对排查有价值，且与全库其它
/// *_at 列保持同一约定（INTEGER Unix 毫秒）。
///
/// 刻意**不建索引**：绝大多数查询是 deleted_at IS NULL（命中几乎全表，
/// 低选择性，索引用不上）；唯一会受益的是「列出已删除」这种罕见的管理查询。
/// 等真有性能问题再补，避免为想象中的查询付写入代价。
const MIGRATION_2_SONGS_SOFT_DELETE: &str = r#"
ALTER TABLE songs ADD COLUMN deleted_at INTEGER;
"#;

/// 第 3 版迁移：给 songs.audio_hash 建索引。
///
/// 为什么需要：S6 的多根去重对**每个新文件**都要做一次
/// `WHERE audio_hash = ?1 AND deleted_at IS NULL`。没有索引就是全表扫，
/// 首次扫描整体退化成 O(文件数 x 行数) —— 一万首的库就是上亿次行访问。
///
/// 为什么**不能**是 UNIQUE：同一份音频在历史上允许多行（例如一条已软删、
/// 一条在库；S6 自己也刻意保证「不软删的只有一条」而不是靠库约束）。
/// 加 UNIQUE 会让「软删行 + 在库行同哈希」这种合法状态插不进去。
const MIGRATION_3_SONGS_AUDIO_HASH_INDEX: &str = r#"
CREATE INDEX idx_songs_audio_hash ON songs(audio_hash);
"#;

/// 第 4 版迁移：把「同步歌词」单独存一列。
///
/// 为什么必须单独一列：ID3 规范里歌词是**两个**概念 —— `USLT`（无时间轴）与
/// `SYLT`（有时间轴）。原先只有 lyrics 一列，读取层只好把 SYLT 削掉时间轴塞进同一列，
/// 于是「文件里的歌词」在库里变成个派生值；编辑器把它当真值展示，一改就把带时间轴的
/// 帧删了（实测复现过数据丢失）。列分开之后 `lyrics` ↔ USLT、`timed_lyrics` ↔ SYLT，
/// 与规范一一对应。
///
/// 存量行 timed_lyrics 为 NULL —— 这是**如实**的：那些文件的歌词确实存在 USLT 里。
///
/// ⚠️ 后续（2026-11-02）这一列**不再只对应 SYLT**：刮削插件返回的 LRC 文本也会写进来。
/// 想看「文件里有没有 SYLT 帧」，得读标签（`SongTagValues.lyrics_timed`），不是这一列。
const MIGRATION_4_SONGS_TIMED_LYRICS: &str = r#"
ALTER TABLE songs ADD COLUMN timed_lyrics TEXT;
"#;

/// 第 5 版迁移：服务端**全局**设置表（与 `user_settings` 不是一回事）。
///
/// 为什么必须另开一张表：`user_settings` 的主键是 `(user_id, key)`，它天然表达
/// 「某人自己的偏好」（断点续播 / 音量）。而自动扫描间隔、插件开关这类东西是
/// **整台服务只有一份**的运维设置，硬塞进用户维度只有两种结果：要么挂在某个
/// 用户名下（换管理员就丢），要么复制成 N 份互相打架。
///
/// `value` 一律是 TEXT：现在存的是「分钟数」和「插件文件名」两种，读取方各自解析
/// 并校验（见 [`crate::server::auto_scan`] 与 [`crate::server::plugins`]），
/// 不在这一层加类型列 —— 加了两条 key 就得跟着改表。
const MIGRATION_5_SERVER_SETTINGS: &str = r#"
CREATE TABLE server_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
"#;

/// 第 6 版迁移：**删掉 `user_settings` 表**。
///
/// 它此前只有一个用途 —— 断点续播（`resume:{song_id}` = 播放到第几毫秒）。2026-10-16
/// 用户判定「歌曲从中间放没意义」，那条链路前后端一起删了，这张表从此**没有任何读者**
/// （实测：库里那 5 行全是 `resume:*`）。
///
/// 用 `IF EXISTS`：全新库走完 v1 会建它、v6 再删掉，保留幂等更安全 —— 万一有人在
/// 别处手工删过表，这里不该因此炸掉整个升级。
///
/// ⚠️ **不可逆**：表连同里面的行一起没了。但那批数据的语义就是"播放位置"，功能已删，
/// 没有保留价值。
const MIGRATION_6_DROP_USER_SETTINGS: &str = r#"
DROP TABLE IF EXISTS user_settings;
"#;

/// 第 7 版迁移：**歌曲问题标记** —— 用户看到信息不对，点一下、留一句话。
///
/// 它只是一个**提醒**，不是工单：没有分类、没有期望值、没有处理人。
/// 管理员自己把歌改好，回来点「完成」即可。
///
/// 与 `song_requests` 是两件事：那边是「库里没有、我想要」，这边是「库里有、但不对」。
const MIGRATION_7_SONG_REPORTS: &str = r#"
CREATE TABLE song_reports (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- 用户的一句话（「歌手是公众号名」），可空：点一下不提也能标
    note       TEXT,
    -- open = 待看；done = 已处理（管理员改完手动点）
    status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX idx_song_reports_status ON song_reports(status);
CREATE INDEX idx_song_reports_song   ON song_reports(song_id);
"#;

/// 校验迁移列表：版本号必须 >= 1 且严格递增。
///
/// [`apply`] 会在动数据库之前先调用它，所以坏的迁移列表永远跑不到 DDL。
pub fn validate(list: &[Migration]) -> Result<(), MigrationError> {
    let mut previous: Option<i64> = None;
    for (index, m) in list.iter().enumerate() {
        if m.version <= 0 {
            return Err(MigrationError::NonPositiveVersion { index, version: m.version });
        }
        if let Some(prev) = previous {
            if m.version == prev {
                return Err(MigrationError::Duplicate { index, version: m.version });
            }
            if m.version < prev {
                return Err(MigrationError::NonIncreasing {
                    index,
                    previous: prev,
                    version: m.version,
                });
            }
        }
        previous = Some(m.version);
    }
    Ok(())
}

/// 本程序支持的最高版本（迁移列表为空时为 0）。
pub fn target_version() -> i64 {
    MIGRATIONS.last().map(|m| m.version).unwrap_or(0)
}

/// 读库里当前已应用的版本；版本表还不存在（全新库）时返回 0。
pub fn current_version(conn: &Connection) -> Result<i64, MigrationError> {
    let exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![VERSION_TABLE],
        |row| row.get(0),
    )?;
    if exists == 0 {
        return Ok(0);
    }
    let max: Option<i64> = conn.query_row(
        &format!("SELECT MAX(version) FROM {VERSION_TABLE}"),
        [],
        |row| row.get(0),
    )?;
    Ok(max.unwrap_or(0))
}

/// 当前版本 / 目标版本快照，方便启动时打一行日志。
pub fn status(conn: &Connection) -> Result<MigrationStatus, MigrationError> {
    Ok(MigrationStatus {
        current: current_version(conn)?,
        target: target_version(),
    })
}

/// 库是否已经是最新版本。
pub fn is_up_to_date(conn: &Connection) -> Result<bool, MigrationError> {
    Ok(status(conn)?.is_up_to_date())
}

/// 应用全部未执行的迁移（[`MIGRATIONS`]）。
///
/// 每个迁移一个事务；已是最新时返回空的 report，不改动任何数据。
pub fn apply(conn: &mut Connection) -> Result<MigrationReport, MigrationError> {
    apply_list(conn, MIGRATIONS)
}

/// 应用给定的迁移列表（测试用合成列表时直接走这里）。
///
/// 只执行「version 大于当前已应用版本」的迁移；重复调用幂等。
pub fn apply_list(
    conn: &mut Connection,
    list: &[Migration],
) -> Result<MigrationReport, MigrationError> {
    validate(list)?;
    ensure_version_table(conn)?;

    let from_version = current_version(conn)?;
    let to_version = list.last().map(|m| m.version).unwrap_or(0);
    if from_version > to_version {
        return Err(MigrationError::FutureSchema {
            current: from_version,
            supported: to_version,
        });
    }

    let mut applied = Vec::new();
    for m in list {
        if m.version <= from_version {
            continue;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(m.sql)?;
        tx.execute(
            &format!(
                "INSERT INTO {VERSION_TABLE} (version, name, applied_at) VALUES (?1, ?2, ?3)"
            ),
            params![m.version, m.name, crate::db::now_unix_ms()],
        )?;
        tx.commit()?;
        applied.push(AppliedMigration {
            version: m.version,
            name: m.name,
        });
    }

    Ok(MigrationReport {
        from_version,
        to_version,
        applied,
    })
}

/// 建版本表（本身不纳入版本管理，用 IF NOT EXISTS 保证可重复调用）。
fn ensure_version_table(conn: &Connection) -> Result<(), MigrationError> {
    conn.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS {VERSION_TABLE} (
            version    INTEGER PRIMARY KEY,
            name       TEXT    NOT NULL,
            applied_at INTEGER NOT NULL
        );"
    ))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::pool::{DbPool, TempDb};
    use rusqlite::Connection;

    /// 画布 ⑨ 要求的 10 张表，减去 2026-10-16 删掉的 `user_settings`（见 v6 迁移）。
    const CANVAS_TABLES: [&str; 9] = [
        "users",
        "albums",
        "songs",
        "playlists",
        "playlist_items",
        "favorites",
        "play_history",
        "song_requests",
        "request_votes",
    ];

    fn temp_pool(tag: &str) -> (DbPool, TempDb) {
        DbPool::open_temp(tag).expect("建临时文件库池")
    }

    fn table_names(conn: &Connection) -> Vec<String> {
        let mut stmt = conn
            .prepare(
                "SELECT name FROM sqlite_master \
                 WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .expect("准备 sqlite_master 查询");
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .expect("查表名");
        rows.map(|r| r.expect("读表名")).collect()
    }

    fn row_count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0))
            .expect("计数")
    }

    /// 某张表的索引名（自省用）。
    fn index_names(conn: &Connection, table: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?1")
            .expect("准备索引自省");
        let rows = stmt.query_map(params![table], |row| row.get::<_, String>(0)).expect("查索引名");
        rows.map(|r| r.expect("读索引名")).collect()
    }

    /// 某张表的列名（自省用）。
    fn column_names(conn: &Connection, table: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .expect("准备列自省");
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .expect("查列名");
        rows.map(|r| r.expect("读列名")).collect()
    }

    #[test]
    fn migration_list_is_strictly_increasing_and_constants_are_sane() {
        assert!(validate(MIGRATIONS).is_ok(), "内置迁移列表必须合法");
        assert_eq!(MIGRATIONS.first().expect("至少一条迁移").version, 1);
        assert_eq!(
            target_version(),
            MIGRATIONS.iter().map(|m| m.version).max().unwrap_or(0)
        );
        assert!(target_version() >= 1);
    }

    #[test]
    fn validate_rejects_duplicate_and_non_increasing_versions() {
        let dup = [
            Migration { version: 1, name: "a", sql: "" },
            Migration { version: 1, name: "b", sql: "" },
        ];
        assert!(matches!(
            validate(&dup),
            Err(MigrationError::Duplicate { index: 1, version: 1 })
        ));

        let dec = [
            Migration { version: 2, name: "a", sql: "" },
            Migration { version: 1, name: "b", sql: "" },
        ];
        assert!(matches!(
            validate(&dec),
            Err(MigrationError::NonIncreasing { index: 1, previous: 2, version: 1 })
        ));

        let zero = [Migration { version: 0, name: "a", sql: "" }];
        assert!(matches!(
            validate(&zero),
            Err(MigrationError::NonPositiveVersion { index: 0, version: 0 })
        ));

        assert!(validate(&[]).is_ok(), "空列表没有可校验的东西");
    }

    #[test]
    fn first_apply_creates_all_ten_canvas_tables() {
        let (pool, _tmp) = temp_pool("mig-create");
        let mut guard = pool.acquire().expect("借连接");
        assert_eq!(current_version(&guard).expect("读版本"), 0, "全新库应无版本表");

        let report = apply(&mut guard).expect("首次迁移");
        assert_eq!(report.from_version, 0);
        assert_eq!(report.to_version, target_version());
        assert_eq!(report.applied.len(), MIGRATIONS.len());
        assert!(report.changed());

        let names = table_names(&guard);
        for table in CANVAS_TABLES {
            assert!(names.iter().any(|n| n == table), "缺表 {table}：{names:?}");
        }
        assert!(names.iter().any(|n| n == VERSION_TABLE));
        assert!(
            !names.iter().any(|n| n.starts_with("sqlite_")),
            "自省查询不该把 SQLite 内部表算进来：{names:?}"
        );
        assert_eq!(row_count(&guard, VERSION_TABLE), MIGRATIONS.len() as i64);
        assert!(is_up_to_date(&guard).expect("读状态"));
    }



    /// 迁移 v3 建的 audio_hash 索引：不仅要存在，还要**真的被查询计划用上** ——
    /// 建了索引但规划器不走，等于白建。
    #[test]
    fn audio_hash_index_exists_and_the_lookup_actually_uses_it() {
        let (pool, _tmp) = temp_pool("mig-hash-index");
        let mut guard = pool.acquire().expect("借连接");
        apply(&mut guard).expect("迁移到最新");

        let idx = index_names(&guard, "songs");
        assert!(
            idx.iter().any(|n| n == "idx_songs_audio_hash"),
            "songs 缺 audio_hash 索引：{idx:?}"
        );

        // S6 去重用的正是这条查询，规划器必须走索引而不是全表扫
        let plan: String = guard
            .query_row(
                "EXPLAIN QUERY PLAN SELECT id FROM songs WHERE audio_hash = ?1 AND deleted_at IS NULL",
                params!["deadbeef"],
                |row| row.get(3),
            )
            .expect("取查询计划");
        assert!(
            plan.contains("idx_songs_audio_hash"),
            "audio_hash 查询没走索引，退化成全表扫：{plan}"
        );
    }

    /// 真实的 v1 → v2 升级路径：只建到 v1、塞一行、再升到 v2。
    /// 断言新列出现，且**升级前的数据没丢**（ALTER TABLE ADD COLUMN 不该动已有行）。
    #[test]
    fn upgrading_from_v1_to_v2_adds_deleted_at_without_losing_rows() {
        let (pool, _tmp) = temp_pool("mig-upgrade-v2");
        let mut guard = pool.acquire().expect("借连接");

        // 1) 只应用第 1 版
        let first = apply_list(&mut guard, &MIGRATIONS[..1]).expect("应用 v1");
        assert_eq!(first.to_version, 1);
        assert!(
            !column_names(&guard, "songs").iter().any(|c| c == "deleted_at"),
            "v1 的 songs 不该有 deleted_at"
        );

        // 2) 塞一行 v1 时代的数据
        guard
            .execute(
                "INSERT INTO songs (file_path, title, added_at, updated_at) \
                 VALUES ('/m/a.mp3', '老歌', 111, 222)",
                [],
            )
            .expect("插入 v1 数据");

        // 3) 升级到完整列表（v1 + v2）
        let second = apply_list(&mut guard, MIGRATIONS).expect("升级到 v2");
        assert_eq!(second.from_version, 1);
        assert_eq!(second.applied.len(), MIGRATIONS.len() - 1, "只该跑 v2");
        assert_eq!(second.applied[0].version, 2);

        // 4) 新列在，旧行数据完好
        assert!(
            column_names(&guard, "songs").iter().any(|c| c == "deleted_at"),
            "升级后 songs 必须多出 deleted_at"
        );
        let (title, deleted): (String, Option<i64>) = guard
            .query_row(
                "SELECT title, deleted_at FROM songs WHERE file_path = '/m/a.mp3'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("读回升级前的行");
        assert_eq!(title, "老歌", "升级不该丢数据");
        assert_eq!(deleted, None, "新列默认应为 NULL（在库）");
    }

    #[test]
    fn second_apply_is_a_noop_and_does_not_touch_version_table() {
        let (pool, _tmp) = temp_pool("mig-idempotent");
        let mut guard = pool.acquire().expect("借连接");
        let first = apply(&mut guard).expect("首次迁移");
        assert!(first.changed());
        let rows_after_first = row_count(&guard, VERSION_TABLE);

        // 迁移 SQL 里刻意没有 IF NOT EXISTS：一旦版本追踪失效，重跑必定撞 table exists
        let second = apply(&mut guard).expect("第二次迁移必须空操作");
        assert!(
            second.applied.is_empty(),
            "不该重复执行迁移：{:?}",
            second.applied
        );
        assert!(!second.changed());
        assert_eq!(second.from_version, first.to_version);
        assert_eq!(second.to_version, first.to_version);
        assert_eq!(row_count(&guard, VERSION_TABLE), rows_after_first);
        assert_eq!(current_version(&guard).expect("读版本"), target_version());
    }

    #[test]
    fn apply_list_skips_applied_versions_and_runs_only_new_ones() {
        let (pool, _tmp) = temp_pool("mig-skip");
        let mut guard = pool.acquire().expect("借连接");
        let v1 = Migration {
            version: 1,
            name: "alpha",
            sql: "CREATE TABLE alpha (id INTEGER PRIMARY KEY);",
        };
        let v2 = Migration {
            version: 2,
            name: "beta",
            sql: "CREATE TABLE beta (id INTEGER PRIMARY KEY);",
        };

        let r1 = apply_list(&mut guard, &[v1]).expect("只应用 v1");
        assert_eq!(
            r1.applied,
            vec![AppliedMigration { version: 1, name: "alpha" }]
        );

        let r2 = apply_list(&mut guard, &[v1, v2]).expect("再应用 v1 + v2");
        assert_eq!(r2.from_version, 1);
        assert_eq!(r2.to_version, 2);
        assert_eq!(
            r2.applied,
            vec![AppliedMigration { version: 2, name: "beta" }],
            "已应用的 v1 必须被跳过"
        );
        assert_eq!(current_version(&guard).expect("读版本"), 2);

        let names = table_names(&guard);
        assert!(names.iter().any(|n| n == "alpha"));
        assert!(names.iter().any(|n| n == "beta"));
    }

    #[test]
    fn old_binary_refuses_to_open_a_newer_schema() {
        let (pool, _tmp) = temp_pool("mig-future");
        let mut guard = pool.acquire().expect("借连接");
        apply(&mut guard).expect("迁移");
        guard
            .execute(
                &format!(
                    "INSERT INTO {VERSION_TABLE} (version, name, applied_at) VALUES (999, 'from_future', 0)"
                ),
                [],
            )
            .expect("伪造未来版本");

        match apply(&mut guard) {
            Err(MigrationError::FutureSchema {
                current: 999,
                supported,
            }) => assert_eq!(supported, target_version()),
            other => panic!("应当拒绝用旧程序打开新库，实际 {other:?}"),
        }
    }

    #[test]
    fn migration_error_display_is_chinese() {
        let cases: Vec<MigrationError> = vec![
            MigrationError::Duplicate { index: 1, version: 3 },
            MigrationError::NonIncreasing { index: 2, previous: 5, version: 4 },
            MigrationError::NonPositiveVersion { index: 0, version: 0 },
            MigrationError::FutureSchema { current: 9, supported: 1 },
        ];
        for e in &cases {
            let text = e.to_string();
            assert!(!text.is_empty());
            assert!(
                text.contains("迁移") || text.contains("schema"),
                "应为中文错误：{text}"
            );
        }
        let _boxed: Box<dyn std::error::Error> =
            Box::new(MigrationError::FutureSchema { current: 9, supported: 1 });
    }
}
