//! 每首歌自己的封面（DB 层）。
//!
//! ## 为什么需要这张表
//!
//! 2026-11-06 之前封面只有两处：`albums.cover_data`（**按专辑共享**）和音频文件里
//! 内嵌的那张。标签编辑页挑了一张新图时，唯一的落点是「写文件」（`PATCH …/tags`）
//! —— 于是「保存到数据库」这条路对封面根本不存在，界面只能灰着保存按钮。
//!
//! 这张表补上那一格：**一首歌一张封面**，随歌曲级联删除。读取顺序见
//! `routes::cover`：song_covers → albums.cover_data → 文件内嵌（命中后回填专辑表）。
//!
//! 为什么不复用 albums 那一列：专辑封面是**整张专辑**的，改一首歌的封面不该
//! 连带把同专辑其它歌的封面也换掉 —— 那是两件事。
use rusqlite::{params, Connection, OptionalExtension};

use crate::db::now_unix_ms;

/// 一行封面：字节 + MIME（MIME 由写入方按**文件头**嗅探，不信声明）。
pub struct SongCover {
    pub data: Vec<u8>,
    pub mime: String,
}

/// 这首歌自己那张封面（没有就返回 `None`，调用方继续往专辑 / 文件里找）。
pub fn get(conn: &Connection, song_id: i64) -> rusqlite::Result<Option<SongCover>> {
    conn.query_row(
        "SELECT data, mime FROM song_covers WHERE song_id = ?1",
        params![song_id],
        |row| {
            Ok(SongCover {
                data: row.get("data")?,
                mime: row.get("mime")?,
            })
        },
    )
    .optional()
}

/// 写入（覆盖）这首歌的封面。
pub fn put(conn: &Connection, song_id: i64, data: &[u8], mime: &str) -> rusqlite::Result<usize> {
    conn.execute(
        "INSERT INTO song_covers (song_id, data, mime, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(song_id) DO UPDATE SET data = excluded.data, mime = excluded.mime,
                                           updated_at = excluded.updated_at",
        params![song_id, data, mime, now_unix_ms()],
    )
}

/// 删掉这首歌自己的封面（回落到专辑 / 文件那张）。
pub fn delete(conn: &Connection, song_id: i64) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM song_covers WHERE song_id = ?1", params![song_id])
}
