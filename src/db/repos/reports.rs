//! 歌曲问题标记的读写。
//!
//! 它只是一个**提醒**：用户点一下、留一句话；管理员改好歌之后把状态标成 done。
//! 没有分类、没有期望值、没有处理人 —— 那些都是工单系统的东西，这里不需要。

use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::db::models::{ReportStatus, SongReport};

use super::RepoResult;

const COLUMNS: &str = "id, song_id, user_id, note, status, created_at, updated_at";

/// 行 → 模型。返回 `rusqlite::Result` 是因为 `query_row` / `query_map` 要的就是它；
/// 枚举解析失败在这里转成 `InvalidColumnType`，上层的 `RepoError` 转换照旧。
fn from_row(row: &Row<'_>) -> rusqlite::Result<SongReport> {
    let status_text: String = row.get("status")?;
    let status = ReportStatus::parse(&status_text).map_err(|_| {
        rusqlite::Error::InvalidColumnType(0, "status".to_string(), rusqlite::types::Type::Text)
    })?;
    Ok(SongReport {
        id: row.get("id")?,
        song_id: row.get("song_id")?,
        user_id: row.get("user_id")?,
        note: row.get("note")?,
        status,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
    })
}

/// 建一条标记。`note` 可空 —— 用户不想写也行。
pub fn insert(conn: &Connection, song_id: i64, user_id: i64, note: Option<&str>) -> RepoResult<i64> {
    let now = crate::db::now_unix_ms();
    conn.execute(
        "INSERT INTO song_reports (song_id, user_id, note, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'open', ?4, ?4)",
        params![song_id, user_id, note, now],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn get(conn: &Connection, id: i64) -> RepoResult<Option<SongReport>> {
    let sql = format!("SELECT {COLUMNS} FROM song_reports WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], from_row).optional()?)
}

/// 某个用户在某首歌上还挂着的标记（用于界面回显「你已经标过了」）。
pub fn open_by_user_on_song(
    conn: &Connection,
    song_id: i64,
    user_id: i64,
) -> RepoResult<Option<SongReport>> {
    let sql = format!(
        "SELECT {COLUMNS} FROM song_reports
         WHERE song_id = ?1 AND user_id = ?2 AND status = 'open'
         ORDER BY id DESC LIMIT 1"
    );
    Ok(conn.query_row(&sql, params![song_id, user_id], from_row).optional()?)
}

/// 某首歌上所有人都还没处理的标记条数（列表里给管理员看「这首歌被报了几次」）。
pub fn count_open_by_song(conn: &Connection, song_id: i64) -> RepoResult<i64> {
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM song_reports WHERE song_id = ?1 AND status = 'open'",
        params![song_id],
        |r| r.get(0),
    )?)
}

/// 管理员的列表。`status = None` 表示不过滤。
pub fn list(conn: &Connection, status: Option<ReportStatus>, limit: i64, offset: i64) -> RepoResult<Vec<SongReport>> {
    let base = format!("SELECT {COLUMNS} FROM song_reports");
    let sql = match status {
        Some(_) => format!("{base} WHERE status = ?1 ORDER BY id DESC LIMIT ?2 OFFSET ?3"),
        None => format!("{base} ORDER BY id DESC LIMIT ?1 OFFSET ?2"),
    };
    let mut stmt = conn.prepare(&sql)?;
    let rows = match status {
        Some(s) => {
            let mapped = stmt.query_map(params![s.as_str(), limit, offset], from_row)?;
            mapped.collect::<Result<Vec<_>, _>>()?
        }
        None => {
            let mapped = stmt.query_map(params![limit, offset], from_row)?;
            mapped.collect::<Result<Vec<_>, _>>()?
        }
    };
    Ok(rows)
}

/// 标成已处理（只有 open → done 一个方向）。返回受影响行数。
pub fn mark_done(conn: &Connection, id: i64) -> RepoResult<usize> {
    let now = crate::db::now_unix_ms();
    Ok(conn.execute(
        "UPDATE song_reports SET status = 'done', updated_at = ?2 WHERE id = ?1 AND status = 'open'",
        params![id, now],
    )?)
}

/// 一首歌上的全部标记（用户看自己有没有标过）。
pub fn list_by_song(conn: &Connection, song_id: i64) -> RepoResult<Vec<SongReport>> {
    let sql = format!("SELECT {COLUMNS} FROM song_reports WHERE song_id = ?1 ORDER BY id DESC");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![song_id], from_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}
