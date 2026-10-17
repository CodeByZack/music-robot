//! server_settings 表读写 —— 整台服务只有一份的运维设置。
//!
//! 与 [`super::settings`]（user_settings）的分工：那边是**某个用户**的偏好，
//! 主键带 user_id；这里是**全员共用一份**的东西 —— 自动扫描间隔、某个刮削插件
//! 的开关。换管理员不该把它们带走，所以不能挂在用户名下。
//!
//! [set] 是 upsert（同一个 key 再写就是覆盖），[delete] 用来「回到默认」：
//! 没有行 = 用代码里的默认值，这比写一个语义为「默认」的字符串更干净。

use rusqlite::{params, Connection};

use crate::db::now_unix_ms;

use super::RepoResult;

/// 读一条设置；行不存在返回 None。
pub fn value(conn: &Connection, key: &str) -> RepoResult<Option<String>> {
    let mut stmt = conn.prepare("SELECT value FROM server_settings WHERE key = ?1")?;
    let mut rows = stmt.query(params![key])?;
    match rows.next()? {
        Some(row) => Ok(Some(row.get(0)?)),
        None => Ok(None),
    }
}

/// 写设置（upsert），`updated_at` 由本层盖章。
pub fn set(conn: &Connection, key: &str, value: &str) -> RepoResult<()> {
    conn.execute(
        "INSERT INTO server_settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now_unix_ms()],
    )?;
    Ok(())
}

/// 删一条设置，返回删掉的行数（没有就是 0）。
pub fn delete(conn: &Connection, key: &str) -> RepoResult<usize> {
    Ok(conn.execute("DELETE FROM server_settings WHERE key = ?1", params![key])?)
}

/// 列出**所有**以 `prefix` 开头的设置，返回 `(去掉前缀的键, 值)`，按键升序。
///
/// 「某类开关挂在 `prefix + 名字` 这种键下」是本表的用法（如插件开关
/// `plugin.disabled.<文件名>`）。用 `substr` 而不是 `LIKE prefix || '%'`：
/// 文件名里出现 `%` 或 `_` 时 LIKE 会把它当通配符，静默匹配到多余的行。
pub fn list_prefix(conn: &Connection, prefix: &str) -> RepoResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT substr(key, ?2 + 1), value FROM server_settings
         WHERE substr(key, 1, ?2) = ?1 ORDER BY key",
    )?;
    let mut rows = stmt.query(params![prefix, prefix.len() as i64])?;
    let mut out: Vec<(String, String)> = Vec::new();
    while let Some(row) = rows.next()? {
        out.push((row.get(0)?, row.get(1)?));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::repos::test_support::TestDb;

    #[test]
    fn server_settings_crud_round_trip_with_upsert() {
        let db = TestDb::new("server-settings-crud");
        let conn = db.conn();

        // 一开始什么都没有 —— 调用方据此回落到代码里的默认值
        assert!(value(&conn, "scan.auto_interval_minutes").expect("查").is_none());

        set(&conn, "scan.auto_interval_minutes", "30").expect("写");
        assert_eq!(
            value(&conn, "scan.auto_interval_minutes").expect("查").as_deref(),
            Some("30")
        );

        // 同一个 key 再写就是覆盖，不会撞主键
        set(&conn, "scan.auto_interval_minutes", "0").expect("覆盖");
        assert_eq!(
            value(&conn, "scan.auto_interval_minutes").expect("查").as_deref(),
            Some("0")
        );

        // 删 = 回到默认
        assert_eq!(delete(&conn, "scan.auto_interval_minutes").expect("删"), 1);
        assert!(value(&conn, "scan.auto_interval_minutes").expect("查").is_none());
        assert_eq!(delete(&conn, "scan.auto_interval_minutes").expect("重复删"), 0);
    }

    #[test]
    fn list_prefix_only_returns_matching_keys_with_prefix_stripped() {
        let db = TestDb::new("server-settings-prefix");
        let conn = db.conn();

        set(&conn, "plugin.disabled.b.js", "1").expect("写 b");
        set(&conn, "plugin.disabled.a.js", "1").expect("写 a");
        set(&conn, "scan.auto_interval_minutes", "15").expect("写不相干的键");

        let disabled = list_prefix(&conn, "plugin.disabled.").expect("枚举插件开关");
        assert_eq!(
            disabled,
            vec![
                ("a.js".to_string(), "1".to_string()),
                ("b.js".to_string(), "1".to_string())
            ],
            "按键升序、且键要去掉前缀"
        );

        // 前缀少一个字符时照样匹配（substr 比的是「前 N 个字符相等」），
        // 返回的键是**去掉前缀之后**剩下的部分 —— 这就是本函数的语义。
        let shorter = list_prefix(&conn, "plugin.disabled").expect("枚举");
        assert_eq!(
            shorter
                .iter()
                .map(|(key, _)| key.as_str())
                .collect::<Vec<_>>(),
            vec![".a.js", ".b.js"]
        );

        // 只有写错的键时才真的空
        assert!(list_prefix(&conn, "plugin.enabled.").expect("枚举").is_empty());
    }

    #[test]
    fn prefix_matching_does_not_treat_underscore_as_a_wildcard() {
        let db = TestDb::new("server-settings-underscore");
        let conn = db.conn();

        // 用 like 前缀时 `_` 会变成单字符通配符，`my_plugin.js` 能匹配上 `my.plugin.js`
        set(&conn, "plugin.disabled.my_plugin.js", "1").expect("写下划线");
        set(&conn, "plugin.disabled.my.plugin.js", "1").expect("写点号");

        let mut names: Vec<String> = list_prefix(&conn, "plugin.disabled.my_plugin.js")
            .expect("枚举")
            .into_iter()
            .map(|(key, _)| key)
            .collect();
        names.sort();
        assert_eq!(names, vec![String::new()], "只应命中前缀完全一致的那一条");
    }
}
