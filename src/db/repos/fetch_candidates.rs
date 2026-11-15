//! 歌曲请求的**下载候选**：staging 里那条已经刮好的文件。
//!
//! 一条请求可以有多条候选（重试、换源、不同版本）。**approve 之前曲库不动**：
//! 文件在 staging，行是 review；approve 时才 move 进曲库并扫描入库，
//! reject 就是删文件 + 标 rejected（行留着，便于「这个源给的版本被拒过」的判断）。
use rusqlite::{params, Connection, OptionalExtension};

use crate::db::now_unix_ms;

/// 候选状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CandidateStatus {
    /// 待人工确认
    Review,
    /// 已入库
    Approved,
    /// 被人拒绝（文件已删）
    Rejected,
    /// 下载 / 刮削过程中失败
    Failed,
}

impl CandidateStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            CandidateStatus::Review => "review",
            CandidateStatus::Approved => "approved",
            CandidateStatus::Rejected => "rejected",
            CandidateStatus::Failed => "failed",
        }
    }

    pub fn parse(s: &str) -> Option<CandidateStatus> {
        match s {
            "review" => Some(CandidateStatus::Review),
            "approved" => Some(CandidateStatus::Approved),
            "rejected" => Some(CandidateStatus::Rejected),
            "failed" => Some(CandidateStatus::Failed),
            _ => None,
        }
    }
}

/// 一条候选。
#[derive(Debug, Clone)]
pub struct FetchCandidate {
    pub id: i64,
    pub request_id: i64,
    pub provider: String,
    pub source_url: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<i64>,
    pub bitrate_bps: Option<i64>,
    pub format: Option<String>,
    pub file_size: Option<i64>,
    /// staging 里的**绝对路径**（入库前不会出现在曲库目录里）
    pub file_path: String,
    /// 打分器给的分（0~1），只有一条候选时用来排序 / 展示
    pub score: f64,
    pub status: CandidateStatus,
    pub error: Option<String>,
    pub created_at: i64,
}

/// 新候选的入参（id / 时间戳由 repo 盖章）。
pub struct NewCandidate<'a> {
    pub request_id: i64,
    pub provider: &'a str,
    pub source_url: Option<&'a str>,
    pub title: Option<&'a str>,
    pub artist: Option<&'a str>,
    pub album: Option<&'a str>,
    pub duration_ms: Option<i64>,
    pub bitrate_bps: Option<i64>,
    pub format: Option<&'a str>,
    pub file_size: Option<i64>,
    pub file_path: &'a str,
    pub score: f64,
    pub status: CandidateStatus,
    pub error: Option<&'a str>,
}

pub fn insert(conn: &Connection, c: &NewCandidate<'_>) -> rusqlite::Result<i64> {
    let now = now_unix_ms();
    conn.execute(
        "INSERT INTO fetch_candidates (
             request_id, provider, source_url, title, artist, album, duration_ms,
             bitrate_bps, format, file_size, file_path, score, status, error,
             created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)",
        params![
            c.request_id,
            c.provider,
            c.source_url,
            c.title,
            c.artist,
            c.album,
            c.duration_ms,
            c.bitrate_bps,
            c.format,
            c.file_size,
            c.file_path,
            c.score,
            c.status.as_str(),
            c.error,
            now,
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

fn row_to_candidate(row: &rusqlite::Row<'_>) -> rusqlite::Result<FetchCandidate> {
    let status: String = row.get("status")?;
    Ok(FetchCandidate {
        id: row.get("id")?,
        request_id: row.get("request_id")?,
        provider: row.get("provider")?,
        source_url: row.get("source_url")?,
        title: row.get("title")?,
        artist: row.get("artist")?,
        album: row.get("album")?,
        duration_ms: row.get("duration_ms")?,
        bitrate_bps: row.get("bitrate_bps")?,
        format: row.get("format")?,
        file_size: row.get("file_size")?,
        file_path: row.get("file_path")?,
        score: row.get("score")?,
        status: CandidateStatus::parse(&status).unwrap_or(CandidateStatus::Failed),
        error: row.get("error")?,
        created_at: row.get("created_at")?,
    })
}

pub fn get(conn: &Connection, id: i64) -> rusqlite::Result<Option<FetchCandidate>> {
    conn.query_row("SELECT * FROM fetch_candidates WHERE id = ?1", params![id], row_to_candidate)
        .optional()
}

/// 某条请求的候选列表（新的在前）。
pub fn list_for_request(conn: &Connection, request_id: i64) -> rusqlite::Result<Vec<FetchCandidate>> {
    let mut stmt = conn.prepare(
        "SELECT * FROM fetch_candidates WHERE request_id = ?1 ORDER BY id DESC LIMIT 50",
    )?;
    let rows = stmt.query_map(params![request_id], row_to_candidate)?;
    rows.collect()
}

/// 这条请求当前**待确认**的候选（新的在前取一条）。没有就 None。
///
/// 批量进度接口用它：一次查询一条请求，避免「查全部候选再过滤」。
pub fn latest_review(conn: &Connection, request_id: i64) -> rusqlite::Result<Option<FetchCandidate>> {
    conn.query_row(
        "SELECT * FROM fetch_candidates
          WHERE request_id = ?1 AND status = 'review'
          ORDER BY id DESC LIMIT 1",
        params![request_id],
        row_to_candidate,
    )
    .optional()
}

/// 改状态（approve / reject / 失败时用）。
pub fn set_status(
    conn: &Connection,
    id: i64,
    status: CandidateStatus,
    error: Option<&str>,
) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE fetch_candidates SET status = ?2, error = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, status.as_str(), error, now_unix_ms()],
    )
}

/// approve 之后把 file_path 改成曲库里的新位置（文件已经搬走了）。
pub fn set_file_path(conn: &Connection, id: i64, file_path: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "UPDATE fetch_candidates SET file_path = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, file_path, now_unix_ms()],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations;
    use crate::db::pool::DbPool;

    /// 返回 **pool**（不是 guard）：guard 的生命周期挂在 pool 上，测试里要能各自借。
    fn pool() -> (DbPool, crate::db::pool::TempDb) {
        let (pool, temp) = DbPool::open_temp("fetch-candidates").expect("临时库");
        let mut guard = pool.acquire().expect("借连接");
        migrations::apply(&mut guard).expect("迁移");
        // 造一条请求行（外键要求）
        guard
            .execute(
                "INSERT INTO users (username, password_hash, role, created_at) VALUES ('u','h','admin',1)",
                [],
            )
            .expect("用户");
        guard
            .execute(
                "INSERT INTO song_requests (user_id, title, artist, dedup_key, status, created_at, updated_at)
                 VALUES (1, '七里香', '周杰伦', 'k', 'pending', 1, 1)",
                [],
            )
            .expect("请求");
        drop(guard); // guard 借的是 pool，必须先放掉才能把 pool 移出去
        (pool, temp)
    }


    #[test]
    fn insert_then_list_and_update() {
        let (pool, _temp) = pool();
        let conn = pool.acquire().expect("借连接");
        let id = insert(
            &conn,
            &NewCandidate {
                request_id: 1,
                provider: "mock",
                source_url: None,
                title: Some("七里香"),
                artist: Some("周杰伦"),
                album: None,
                duration_ms: Some(299_000),
                bitrate_bps: Some(320_000),
                format: Some("mp3"),
                file_size: Some(1024),
                file_path: "/tmp/x.mp3",
                score: 0.92,
                status: CandidateStatus::Review,
                error: None,
            },
        )
        .expect("插入");
        let got = get(&conn, id).expect("读").expect("存在");
        assert_eq!(got.status, CandidateStatus::Review);
        assert_eq!(got.score, 0.92);

        assert_eq!(list_for_request(&conn, 1).expect("列表").len(), 1);
        set_status(&conn, id, CandidateStatus::Rejected, Some("用户拒绝")).expect("改状态");
        let got = get(&conn, id).expect("读").expect("存在");
        assert_eq!(got.status, CandidateStatus::Rejected);
        assert_eq!(got.error.as_deref(), Some("用户拒绝"));
    }
}
