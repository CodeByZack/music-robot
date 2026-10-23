//! 库根的**运行期管理**：数据库是权威，环境变量 / 配置文件只作「首次种子」。
//!
//! ## 规则（一句话）
//!
//! `server_settings` 里有 `library.roots` 这一行 → **用它**；没有这一行 →
//! 用 `config.storage.library_roots`（也就是 env / config.json 里的值，即"种子"）。
//!
//! ## 为什么不是「env 永远赢」
//!
//! 用户 2026-10-16 拍板：要能在界面上加库根、且**立刻生效**（Emby / Jellyfin 就是这模型）。
//! 那就必须让数据库成为权威 —— 否则只有两种下场：要么界面默默盖掉 `.env`（与文档
//! 写的优先级自相矛盾），要么 `.env` 设了之后界面点了没反应（那个"看着成功了、
//! 重启没变化"的陷阱，正是旧界面拼命想避开的东西）。
//!
//! 于是 env / config 降级为**首次种子**：只有数据库还没有这一行时才被读。
//!
//! ## 首次写入必须写全量
//!
//! 用户第一次改（加或删）时要写的是**改动后的完整列表**，不是只写新加的那一条 ——
//! 否则 config 里原来的根会被无声丢掉。[`effective`] 给的就是那个"原来的"。
//!
//! ## 坏行兜底
//!
//! 数据库里那行解析不出库根（空串）时**退回 config 并打 warning**，不让一行坏数据把服务弄瘸。

use std::path::Path;

use crate::config::{split_roots, Config, LIBRARY_ROOTS_ENV};
use crate::db::pool::DbPool;
use crate::db::repos::server_settings;
use crate::serverlog;

/// 库根在 `server_settings` 里的键。值 = 路径列表，分隔符与 `MR_LIBRARY_ROOTS` 同形。
///
/// 落库时用逗号分隔：`split_roots` 在两个平台上都认它，而 `:` 在 Windows 上会撞盘符。
pub const ROOTS_KEY: &str = "library.roots";

/// 生效的库根来自哪一层 —— 给界面说人话用。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RootsSource {
    /// 数据库里有这一行：界面上改过，**这是权威**。
    Database,
    /// 数据库里没有：用的还是配置里的"种子"值。
    ConfigSeed,
}

impl RootsSource {
    /// 进 JSON 的稳定取值（前端按 `"database" | "config_seed"` 判）。
    pub fn as_str(self) -> &'static str {
        match self {
            RootsSource::Database => "database",
            RootsSource::ConfigSeed => "config_seed",
        }
    }
}

/// 库根管理可能出的两类错。
#[derive(Debug)]
pub enum RootsError {
    /// 读库 / 落库失败。
    Database(String),
    /// 用户提交的路径不合法（会变成 400）。
    Invalid(String),
}

impl std::fmt::Display for RootsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RootsError::Database(m) => write!(f, "库根数据库操作失败：{m}"),
            RootsError::Invalid(m) => write!(f, "{m}"),
        }
    }
}

/// 读生效的库根与它的来源。
///
/// 只在启动时调一次；`AppState` 把结果与来源一起记下来，之后按内存里的跑
/// （改根走 [`apply`]）。**别在请求路径里调它** —— 那会变成每请求一次查库。
pub fn effective(db: &DbPool, config: &Config) -> Result<(Vec<String>, RootsSource), RootsError> {
    let conn = db.acquire().map_err(|e| RootsError::Database(e.to_string()))?;
    let row =
        server_settings::value(&conn, ROOTS_KEY).map_err(|e| RootsError::Database(e.to_string()))?;
    let Some(raw) = row else {
        // 首次种子：**只收真实存在的目录**。
        //
        // 内置默认是 `/music`（容器里的挂载点），本机通常没有这个目录。
        // 无条件塞进去的后果不是「多一行」，而是**连累整个库根列表不可用**：
        // `PUT /api/library/roots` 是整表校验，用户加自己的路径时请求里带着
        // 这条不存在的根 → 整单 400，界面上「添加」永远失败（2026-10-22 实测）。
        //
        // 过滤掉的只是**不存在的种子**；数据库里已经存着的值不受影响（上面那条分支）。
        let seed: Vec<String> = config
            .storage
            .library_roots
            .iter()
            .filter(|p| std::path::Path::new(p).is_dir())
            .cloned()
            .collect();
        return Ok((seed, RootsSource::ConfigSeed));
    };
    let roots = split_roots(&raw);
    if roots.is_empty() {
        // 坏行兜底：不让一行空数据把服务弄瘸。
        serverlog::warn("library", format!("{ROOTS_KEY} 解析不出任何库根，退回配置里的值"));
        return Ok((config.storage.library_roots.clone(), RootsSource::ConfigSeed));
    }
    Ok((roots, RootsSource::Database))
}

/// 把一个路径列表落进数据库（全量 upsert）。
pub fn save(db: &DbPool, roots: &[String]) -> Result<(), RootsError> {
    let conn = db.acquire().map_err(|e| RootsError::Database(e.to_string()))?;
    server_settings::set(&conn, ROOTS_KEY, &roots.join(","))
        .map_err(|e| RootsError::Database(e.to_string()))?;
    Ok(())
}

/// 校验用户提交的路径列表：**每一条都必须存在且是目录**。
///
/// 为什么要在这里就把关：`FileStorage` 现在会跳过不可用的根（见 storage.rs），
/// 一个手滑的路径不会让全库 500，但会让那一根**静默地什么都不扫** —— 与其让人在界面上
/// 猜"为什么这个根没歌"，不如在提交时就说清楚。
pub fn validate(paths: &[String]) -> Result<Vec<String>, RootsError> {
    let mut out: Vec<String> = Vec::new();
    for raw in paths {
        let p = raw.trim();
        if p.is_empty() {
            continue;
        }
        let path = Path::new(p);
        match std::fs::metadata(path) {
            Ok(m) if m.is_dir() => out.push(p.to_string()),
            Ok(_) => return Err(RootsError::Invalid(format!("「{p}」不是目录"))),
            Err(e) => return Err(RootsError::Invalid(format!("「{p}」读不到：{e}"))),
        }
    }
    if out.is_empty() {
        return Err(RootsError::Invalid("至少要有一个库根".to_string()));
    }
    Ok(out)
}

/// 提醒：数据库权威之后，环境变量不再生效。启动时只喊一次（在这里，不在每请求的路径上）。
pub fn warn_if_env_ignored(source: RootsSource) {
    if source == RootsSource::Database && std::env::var(LIBRARY_ROOTS_ENV).is_ok() {
        serverlog::warn(
            "library",
            format!("库根以数据库为准；环境变量 {LIBRARY_ROOTS_ENV} 已不再生效（要改请在设置页里改）"),
        );
    }
}
