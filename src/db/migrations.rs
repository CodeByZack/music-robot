//! 数据库结构（**开发期：直接建最新结构，不做迁移**）。
//!
//! 2026-11-15 用户明确要求：「开发过程中不需要迁移，把相关代码删掉」。
//! 之前的版本表 + 逐版迁移（v1..v12）已经删掉 —— 开发期直接按**最新结构**建库，
//! 需要改表就改这里的 DDL、把开发库删掉重建。
//!
//! ## 约定
//!
//! * 全部语句都是 IF NOT EXISTS：`apply` 可以重复调用（测试里每个用例都会走一遍），
//!   已经存在的库不会被破坏；
//! * 只建表与索引，不写数据；种子数据由各自的模块负责；
//! * 这是**唯一的 schema 事实来源**：改结构就改这里，别再写增量脚本。

use rusqlite::Connection;

/// 最新 schema。每条语句都带 IF NOT EXISTS，所以可以反复执行。
pub const SCHEMA: &str = r#"
-- ── 用户 ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL,
    password_hash TEXT    NOT NULL,
    role          TEXT    NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    created_at    INTEGER NOT NULL,
    last_login    INTEGER,
    UNIQUE (username)
);

-- ── 专辑（不存 song_count，查询时 GROUP BY 现算）─────────────────────
CREATE TABLE IF NOT EXISTS albums (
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
-- 没有 scrape_error：逐曲原因在 scrape_logs 里，两处真相迟早不一致。
CREATE TABLE IF NOT EXISTS songs (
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
    timed_lyrics  TEXT,
    scrape_status TEXT    NOT NULL DEFAULT 'pending'
                          CHECK (scrape_status IN ('pending', 'processing', 'done', 'failed')),
    scrape_at     INTEGER,
    added_at      INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    deleted_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_songs_format        ON songs(format);
CREATE INDEX IF NOT EXISTS idx_songs_artists       ON songs(artists);
CREATE INDEX IF NOT EXISTS idx_songs_album_id      ON songs(album_id);
CREATE INDEX IF NOT EXISTS idx_songs_added_at      ON songs(added_at);
CREATE INDEX IF NOT EXISTS idx_songs_scrape_status ON songs(scrape_status);
CREATE INDEX IF NOT EXISTS idx_songs_audio_hash    ON songs(audio_hash);

-- ── 歌单 ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS playlists (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL,
    description TEXT,
    is_public   INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0, 1)),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_playlists_user ON playlists(user_id);

CREATE TABLE IF NOT EXISTS playlist_items (
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    song_id     INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    added_at    INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, song_id)
);
CREATE INDEX IF NOT EXISTS idx_playlist_items_song ON playlist_items(song_id);

CREATE TABLE IF NOT EXISTS favorites (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    UNIQUE (user_id, song_id)
);
CREATE INDEX IF NOT EXISTS idx_favorites_song ON favorites(song_id);

CREATE TABLE IF NOT EXISTS play_history (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    song_id              INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    played_at            INTEGER NOT NULL,
    duration_listened_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_play_history_user_time ON play_history(user_id, played_at);
CREATE INDEX IF NOT EXISTS idx_play_history_song      ON play_history(song_id);

-- ── 点歌请求 ─────────────────────────────────────────────────────────
-- 只有 pending / done / rejected：真正的「处理中」由下载候选（fetch_candidates）表达。
CREATE TABLE IF NOT EXISTS song_requests (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title         TEXT    NOT NULL,
    artist        TEXT,
    album         TEXT,
    note          TEXT,
    dedup_key     TEXT    NOT NULL,
    status        TEXT    NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending', 'done', 'rejected')),
    reject_reason TEXT,
    song_id       INTEGER REFERENCES songs(id) ON DELETE SET NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_song_requests_dedup ON song_requests(dedup_key);
CREATE INDEX IF NOT EXISTS idx_song_requests_status ON song_requests(status);
CREATE INDEX IF NOT EXISTS idx_song_requests_song   ON song_requests(song_id);

CREATE TABLE IF NOT EXISTS request_votes (
    request_id INTEGER NOT NULL REFERENCES song_requests(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (request_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_request_votes_user ON request_votes(user_id);

-- ── 服务端设置（全局共享的 key/value）───────────────────────────────
CREATE TABLE IF NOT EXISTS server_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

-- ── 歌曲问题标记 ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS song_reports (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id    INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    note       TEXT,
    status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_song_reports_status ON song_reports(status);
CREATE INDEX IF NOT EXISTS idx_song_reports_song   ON song_reports(song_id);

-- ── 刮削日志（每批每首一条）─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS scrape_logs (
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
CREATE INDEX IF NOT EXISTS idx_scrape_logs_batch ON scrape_logs(batch_id);
CREATE INDEX IF NOT EXISTS idx_scrape_logs_song  ON scrape_logs(song_id);

-- ── 每首歌自己的封面（编辑页「保存到数据库」的落点）────────────────
CREATE TABLE IF NOT EXISTS song_covers (
    song_id    INTEGER PRIMARY KEY REFERENCES songs(id) ON DELETE CASCADE,
    data       BLOB    NOT NULL,
    mime       TEXT    NOT NULL,
    updated_at INTEGER NOT NULL
);

-- ── 歌曲请求的下载候选（staging 里那份已经刮好的文件）────────────────
CREATE TABLE IF NOT EXISTS fetch_candidates (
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
CREATE INDEX IF NOT EXISTS idx_fetch_candidates_request ON fetch_candidates(request_id);
"#;

/// 本次 apply 的结果（目前只有「是不是新建的库」一个信息，启动日志用）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SchemaReport {
    /// 执行前库是空的（连 users 表都没有）
    pub created: bool,
}

impl SchemaReport {
    /// 本次是否真的建了结构
    pub fn changed(&self) -> bool {
        self.created
    }
}

/// 建表 / 建索引。**可重复调用**：全部语句都是 IF NOT EXISTS。
pub fn apply(conn: &mut Connection) -> rusqlite::Result<SchemaReport> {
    let created = !table_exists(conn, "users")?;
    conn.execute_batch(SCHEMA)?;
    Ok(SchemaReport { created })
}

fn table_exists(conn: &Connection, name: &str) -> rusqlite::Result<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        [name],
        |row| row.get(0),
    )?;
    Ok(n > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().expect("内存库");
        conn
    }

    #[test]
    fn apply_creates_every_table() {
        let mut conn = conn();
        let report = apply(&mut conn).expect("建表");
        assert!(report.created, "空库应当算新建");
        for table in [
            "users", "albums", "songs", "playlists", "playlist_items", "favorites",
            "play_history", "song_requests", "request_votes", "server_settings",
            "song_reports", "scrape_logs", "song_covers", "fetch_candidates",
        ] {
            assert!(table_exists(&conn, table).expect("查表"), "缺表：{table}");
        }
        // 已删掉的表不该再出现
        assert!(!table_exists(&conn, "user_settings").expect("查表"));
    }

    #[test]
    fn apply_is_idempotent() {
        let mut conn = conn();
        apply(&mut conn).expect("第一次");
        let again = apply(&mut conn).expect("第二次");
        assert!(!again.created, "已有库不该算新建");
    }

    #[test]
    fn songs_has_soft_delete_and_timed_lyrics_but_no_scrape_error() {
        let mut conn = conn();
        apply(&mut conn).expect("建表");
        let cols: Vec<String> = {
            let mut stmt = conn.prepare("PRAGMA table_info(songs)").expect("pragma");
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(1))
                .expect("查列");
            rows.filter_map(Result::ok).collect()
        };
        assert!(cols.iter().any(|c| c == "deleted_at"), "缺 deleted_at：{cols:?}");
        assert!(cols.iter().any(|c| c == "timed_lyrics"), "缺 timed_lyrics：{cols:?}");
        assert!(!cols.iter().any(|c| c == "scrape_error"), "scrape_error 应当已删除");
    }

    #[test]
    fn request_status_rejects_processing() {
        let mut conn = conn();
        apply(&mut conn).expect("建表");
        conn.execute(
            "INSERT INTO users (username, password_hash, role, created_at) VALUES ('u','h','user',1)",
            [],
        )
        .expect("用户");
        let ok = conn.execute(
            "INSERT INTO song_requests (user_id, title, dedup_key, created_at, updated_at) VALUES (1,'七里香','k',1,1)",
            [],
        );
        assert!(ok.is_ok(), "pending 应当能插入");
        let bad = conn.execute(
            "INSERT INTO song_requests (user_id, title, dedup_key, status, created_at, updated_at) VALUES (1,'晴天','k2','processing',1,1)",
            [],
        );
        assert!(bad.is_err(), "processing 不该再被接受");
    }
}