//! `scrape_logs` 的**读侧** —— 按批次汇总。
//!
//! 写入在 `service::scrape`：逐曲一条 `insert_log`，跑完一批后 `prune_logs` 只留最近 20 批。
//! 表结构见迁移 v8（batch_id / song_id / outcome / plugin / confidence / detail / created_at）。
//!
//! ## 为什么读的是「批次」而不是「日志行」
//!
//! 逐曲记录一屏能刷出 100 行，看的人只想知道「**这一批**刮得怎么样、哪几首没刮到」。
//! 把同一批折成一行（总数 / 命中 / 未命中 / 跳过 / 用时 / 各插件各命中几首），
//! 再让界面按需展开明细 —— 这才是这个功能要回答的问题。

use rusqlite::{params, Connection};

use super::RepoResult;

/// 一批刮削的汇总。
#[derive(Debug, Clone, PartialEq)]
pub struct BatchSummary {
    /// 形如 `scrape-1793710442449-0`（见 `server::jobs::next_batch_id`）。
    pub batch_id: String,
    /// 批次开始时间（毫秒）。从 batch_id 里解析，比「第一条日志的时间」准 ——
    /// 批次建好到第一条日志之间还有几步准备工作。
    pub started_at: i64,
    /// 最后一条日志的时间（毫秒）。批次结束时不会补一条总账，这是最接近的近似。
    pub finished_at: i64,
    pub total: i64,
    /// 命中并**落库**的曲目数
    pub done: i64,
    /// 所有插件都没到阈值
    pub failed: i64,
    /// 被别的批次占着（processing）而跳过的
    pub skipped_busy: i64,
    /// 过程出错（写库失败、插件崩溃等）
    pub error: i64,
    /// 命中的插件分布，按命中数降序：`[("qq", 40), ("netease", 22)]`
    pub plugins: Vec<(String, i64)>,
}

/// 最近 `limit` 个批次，**新的在前**。
///
/// 顺序按 `batch_id` 降序：它形如 `scrape-<毫秒>-<序号>`，字符串序就是时间序
/// （毫秒时间戳等长，几百年内不会变）。`prune_logs` 的保留策略用的是同一条假设。
pub fn batches(conn: &Connection, limit: i64) -> RepoResult<Vec<BatchSummary>> {
    let mut stmt = conn.prepare(
        concat!(
            "SELECT batch_id, MIN(created_at), MAX(created_at), COUNT(*), ",
            "SUM(outcome = 'done') AS done, SUM(outcome = 'failed') AS failed, ",
            "SUM(outcome = 'skipped_busy') AS skipped, SUM(outcome = 'error') AS err ",
            "FROM scrape_logs GROUP BY batch_id ORDER BY batch_id DESC LIMIT ?1",
        ),
    )?;
    let rows = stmt.query_map(params![limit], |row| {
        let first: i64 = row.get(1)?;
        let last: i64 = row.get(2)?;
        let batch_id: String = row.get(0)?;
        Ok(BatchSummary {
            started_at: started_at_from_id(&batch_id).unwrap_or(first),
            finished_at: last,
            total: row.get(3)?,
            done: row.get(4)?,
            failed: row.get(5)?,
            skipped_busy: row.get(6)?,
            error: row.get(7)?,
            plugins: Vec::new(),
            batch_id,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    if out.is_empty() {
        return Ok(out);
    }

    // 插件分布单独一条聚合查询（不要每批再查一次 —— 那是 N+1）。
    let mut stmt = conn.prepare(
        concat!(
            "SELECT batch_id, plugin, COUNT(*) FROM scrape_logs ",
            "WHERE outcome = 'done' AND plugin IS NOT NULL GROUP BY batch_id, plugin",
        ),
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
        ))
    })?;
    for row in rows {
        let (batch_id, plugin, hits) = row?;
        if let Some(batch) = out.iter_mut().find(|b| b.batch_id == batch_id) {
            batch.plugins.push((plugin, hits));
        }
    }
    // 每个批次内部按命中数降序（GROUP BY 不保证顺序）。
    for batch in &mut out {
        batch.plugins.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    }
    Ok(out)
}

/// `scrape-1793710442449-0` → `1793710442449`。解析不出来返回 None（调用方退回首条日志时间）。
fn started_at_from_id(batch_id: &str) -> Option<i64> {
    batch_id
        .strip_prefix("scrape-")?
        .split('-')
        .next()?
        .parse::<i64>()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::repos::test_support::TestDb;

    fn log(conn: &Connection, batch: &str, song: i64, outcome: &str, plugin: Option<&str>, at: i64) {
        conn.execute(
            concat!(
                "INSERT INTO scrape_logs ",
                "(batch_id, song_id, outcome, plugin, confidence, detail, created_at) ",
                "VALUES (?1, ?2, ?3, ?4, 0.9, ?5, ?6)",
            ),
            params![batch, song, outcome, plugin, "{}", at],
        )
        .expect("插日志");
    }

    #[test]
    fn batches_fold_per_song_rows_into_one_line_per_batch() {
        let db = TestDb::new("scrape-logs-batches");
        let conn = db.conn();
        let b1 = "scrape-1793710442449-0";
        let b2 = "scrape-1793710500000-1";
        log(&conn, b1, 1, "done", Some("qq"), 1000);
        log(&conn, b1, 2, "done", Some("qq"), 1100);
        log(&conn, b1, 3, "failed", None, 1200);
        log(&conn, b1, 4, "skipped_busy", None, 1300);
        log(&conn, b2, 5, "done", Some("netease"), 2000);
        log(&conn, b2, 6, "error", None, 2100);

        let all = batches(&conn, 10).expect("查批次");
        assert_eq!(all.len(), 2, "两批各一行");
        assert_eq!(all[0].batch_id, b2, "新的在前");
        assert_eq!(all[0].total, 2);
        assert_eq!(all[0].done, 1);
        assert_eq!(all[0].error, 1);
        assert_eq!(all[0].plugins, vec![("netease".to_string(), 1)]);

        let first = &all[1];
        assert_eq!(first.total, 4);
        assert_eq!(
            (first.done, first.failed, first.skipped_busy, first.error),
            (2, 1, 1, 0)
        );
        assert_eq!(
            first.plugins,
            vec![("qq".to_string(), 2)],
            "同一插件命中两首要折成一条"
        );
        // 开始时间取 batch_id 里的毫秒，不是首条日志的 1000
        assert_eq!(first.started_at, 1793710442449);
        assert_eq!(first.finished_at, 1300);
    }

    #[test]
    fn limit_keeps_the_newest_batches() {
        let db = TestDb::new("scrape-logs-limit");
        let conn = db.conn();
        for i in 0..5 {
            let batch = format!("scrape-{}-0", 1793710000000i64 + i);
            log(&conn, &batch, i, "done", Some("qq"), 1000 + i);
        }
        let got = batches(&conn, 2).expect("查批次");
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].batch_id, "scrape-1793710000004-0", "最新的在最前");
    }

    #[test]
    fn unknown_batch_prefix_falls_back_to_first_log_time() {
        // 老数据 / 手工插入的行可能不是 scrape-<ms>-<seq>，不能因此算出 1970 年
        let db = TestDb::new("scrape-logs-fallback");
        let conn = db.conn();
        log(&conn, "手工批次", 1, "done", Some("qq"), 12345);
        let got = batches(&conn, 10).expect("查批次");
        assert_eq!(got[0].started_at, 12345);
    }

    #[test]
    fn empty_table_is_not_an_error() {
        let db = TestDb::new("scrape-logs-empty");
        assert!(batches(&db.conn(), 10).expect("查批次").is_empty());
    }
}
