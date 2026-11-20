//! 刮削插件的**管理面**：清单快照、单个插件的开关、热重载。
//!
//! 职责边界：插件目录怎么扫、清单怎么解析是 [`crate::plugin`] 的事；这里只做
//! 「运维视角」的三件事 ——
//!
//!   1. 把「加载了什么、跳过了什么、当前开着哪些」整理成一份能直接进 JSON 的快照；
//!   2. 把开关（`server_settings` 里的 `plugin.disabled.<文件名>`）落库；
//!   3. 重扫目录 + 按开关重建 [`ScrapeService`]，**不用重启服务**。
//!
//! ## 为什么需要「重建」而不是就地改
//!
//! 插件表是在 [`ScrapeService::new`] 里变成 worker 池的（每个插件一个池 + 一个回收
//! 线程），构造之后就没有增删插件的接口。与其给池加一套「运行中增删」的并发复杂度，
//! 不如整只换掉：`BatchRunner` 住在 [`AppState::scrape`] 的槽位里，换的是槽位里的
//! `Arc`。正在跑的批次持有旧 `Arc`，跑完自然释放（池的 `Drop` 会回收空闲子进程）；
//! 新批次拿新 `Arc`。两类任务由 [`crate::server::jobs`] 的单例锁保证不会同时跑。
//!
//! ## 为什么开关按**文件名**记
//!
//! 文件名是插件在磁盘上唯一稳定的身份：清单里的 `name` 是插件自己写的，两个插件
//! 可以重名；而尝试顺序本来就是按文件名升序排的（见 [`crate::plugin::registry`]）。

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;

use crate::config::Config;
use crate::db::pool::DbPool;
use crate::db::repos::server_settings;
use crate::plugin::registry::{PROVIDER_DIR, SCRAPER_DIR};
use crate::plugin::{LoadReport, PluginMeta, PluginRegistry};
use crate::service::{BatchRunner, ScrapePlugin, ScrapeService};
use crate::watcher::SelfWriteRegistry;

use super::state::AppState;

/// 插件开关在 `server_settings` 里的键前缀，完整键是 `plugin.disabled.<文件名>`。
///
/// **只记「关掉的」**：默认全开，所以没有行的插件就是启用状态 —— 新丢进来的插件
/// 不需要任何操作就是生效的（这正是用户期待的默认行为）。
pub const DISABLED_PREFIX: &str = "plugin.disabled.";

/// 尝试顺序在 `server_settings` 里的键，值是 JSON 数组（文件名，含扩展名）。
///
/// **空 / 没这一行 = 用默认顺序**（偏好表 + 文件名）。只有用户拖过才会写它 ——
/// 这样默认顺序将来调整（比如加一个更好的源）时，没拖过的人还能自动受益。
pub const ORDER_KEY: &str = "plugin.order";

/// 一个已经加载成功的插件（管理页面的一行）。
#[derive(Debug, Clone)]
pub struct LoadedPlugin {
    /// 文件名（开关与尝试顺序都以它为准）
    pub file: String,
    /// 解析出来的清单
    pub meta: PluginMeta,
    /// 当前是否参与刮削
    pub enabled: bool,
}

/// 插件目录的一次快照。
#[derive(Debug, Clone)]
pub struct PluginInventory {
    /// 插件目录（配置里的原样值，不解析成绝对路径 —— 与库根那节口径一致）
    pub dir: PathBuf,
    /// 目录是否存在（不存在是全新安装的常态，不是错误）
    pub dir_exists: bool,
    /// 已加载的插件，**按尝试顺序**（文件名升序）
    pub loaded: Vec<LoadedPlugin>,
    /// 被跳过的文件：`(文件名, 中文原因)`；目录整体读不了时第一项是目录路径
    pub skipped: Vec<(String, String)>,
}

impl PluginInventory {
    /// 真正参与刮削的插件数。
    pub fn enabled_count(&self) -> usize {
        self.loaded.iter().filter(|p| p.enabled).count()
    }
}

/// 管理面可能出的错（路由层据此转 400 / 404 / 500）。
#[derive(Debug)]
pub enum PluginAdminError {
    /// 指定的插件不在当前清单里（文件名写错 / 已被删掉）
    NotFound { file: String },
    /// 请求本身不成立（顺序和当前清单对不上等）
    BadRequest(String),
    /// 数据库读写失败
    Database(String),
}

impl std::fmt::Display for PluginAdminError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PluginAdminError::NotFound { file } => {
                write!(f, "插件目录里没有这个插件：{file}")
            }
            PluginAdminError::BadRequest(m) => f.write_str(m),
            PluginAdminError::Database(e) => write!(f, "读写插件开关失败：{e}"),
        }
    }
}

/// 扫插件目录、解析清单，并打一行启动日志。
///
/// 日志不是可选装饰：目录不存在、插件全被跳过、kind 不是 scraper…… 这些都不会让
/// 启动失败；不显式打出来，「刮削为什么没工作」就会变成排查噩梦。
pub fn load(config: &Config, order: &[String]) -> PluginRegistry {
    let dir = PathBuf::from(&config.plugins.dir);
    let work_root = std::env::temp_dir().join(super::state::PLUGIN_WORK_ROOT);
    let registry = PluginRegistry::load(&dir, config.plugins.sandbox_config(), work_root, order);
    log_load_report(&dir, &registry);
    registry
}

/// 把**根目录里平铺的**老插件搬进 `scraper/` / `provider/`（2026-11-20 起按类型分目录）。
///
/// 两种形态都合法，这里只处理老布局：
///   * 根目录 `<name>.js`             → `<kind>/<name>.js`（单文件插件，刮削基本都是这种）
///   * `<kind>/<name>/plugin.js`      → 保持不动（带 bin/ 等附属文件的插件，比如 yt-dlp）
///
/// 只搬清单能解析、kind 是 scraper / provider 的普通文件；目标已存在就跳过（绝不覆盖）。
/// 幂等：没有可搬的就是空转。只在 serve 启动时做 —— 一次性迁移，别混进「重新加载」。
pub fn migrate_layout(dir: &str) {
    let base = PathBuf::from(dir);
    if !base.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(&base) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if !ft.is_file() {
            continue;
        }
        let name = entry.file_name();
        let file = name.to_string_lossy().into_owned();
        if file.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = crate::plugin::manifest::parse_manifest(&path) else {
            continue;
        };
        let kind = match meta.kind {
            crate::plugin::manifest::PluginKind::Scraper => SCRAPER_DIR,
            crate::plugin::manifest::PluginKind::Provider => PROVIDER_DIR,
            _ => continue,
        };
        let kind_dir = base.join(kind);
        if let Err(e) = std::fs::create_dir_all(&kind_dir) {
            crate::serverlog::warn(
                "plugin",
                format!("建不了插件目录 {}：{e}", kind_dir.display()),
            );
            continue;
        }
        let target = kind_dir.join(&file);
        if target.exists() {
            crate::serverlog::warn(
                "plugin",
                format!("{kind}/{file} 已存在，根目录这份没搬（会被忽略）"),
            );
            continue;
        }
        match std::fs::rename(&path, &target) {
            Ok(()) => crate::serverlog::info("plugin", format!("插件 {file} 已移入 {kind}/")),
            Err(e) => crate::serverlog::warn("plugin", format!("搬不动插件 {file}：{e}")),
        }
    }
}
/// 把加载报告写日志：加载了哪些（含顺序）、跳过了哪些及原因；一个都没加载到时给醒目警告。
pub fn log_load_report(dir: &std::path::Path, registry: &PluginRegistry) {
    let report = registry.report();
    if report.loaded.is_empty() {
        if dir.is_dir() {
            crate::serverlog::warn(
                "plugin",
                format!(
                    "插件目录「{}」里一个可用的刮削插件都没有，POST /api/scrape 会把所有歌标记为 failed。\
                     请放入 scraper 单文件插件（可参考仓库里的 plugins/examples/example.js）。",
                    dir.display()
                ),
            );
        } else {
            crate::serverlog::warn(
                "plugin",
                format!(
                    "插件目录「{}」不存在，没有任何刮削插件，POST /api/scrape 会把所有歌标记为 failed。\
                     把插件放进去就行（目录会在启动时自动建好）。",
                    dir.display()
                ),
            );
        }
    } else {
        // 刮削 / 下载是两条线，日志里分开报 —— 否则「加载了 6 个」会让人以为
        // yt-dlp（provider）也参与刮削。
        let scrapers: Vec<&str> = registry.plugins().iter().map(|p| p.meta.name.as_str()).collect();
        let providers: Vec<&str> = registry.providers().iter().map(|p| p.meta.name.as_str()).collect();
        crate::serverlog::info(
            "plugin",
            format!(
                "已加载 {} 个刮削插件（按优先级尝试、命中即停）：{}",
                scrapers.len(),
                if scrapers.is_empty() { "（无）".to_string() } else { scrapers.join(" / ") }
            ),
        );
        crate::serverlog::info(
            "plugin",
            format!(
                "已加载 {} 个下载（provider）插件：{}",
                providers.len(),
                if providers.is_empty() { "（无，歌曲请求无法自动获取）".to_string() } else { providers.join(" / ") }
            ),
        );
    }
    for (file, reason) in &report.skipped {
        crate::serverlog::warn("plugin", format!("插件「{file}」被跳过：{reason}"));
    }
}

/// 读当前被关掉的插件文件名集合。
pub fn disabled_files(db: &DbPool) -> Result<BTreeSet<String>, PluginAdminError> {
    let conn = db
        .acquire()
        .map_err(|e| PluginAdminError::Database(e.to_string()))?;
    let rows = server_settings::list_prefix(&conn, DISABLED_PREFIX)
        .map_err(|e| PluginAdminError::Database(e.to_string()))?;
    Ok(rows.into_iter().map(|(file, _)| file).collect())
}

/// 读用户拖出来的顺序；坏了 / 没存过都当「没拖过」（空表），不让一行坏数据挡住启动。
pub fn saved_order(db: &DbPool) -> Result<Vec<String>, PluginAdminError> {
    let conn = db
        .acquire()
        .map_err(|e| PluginAdminError::Database(e.to_string()))?;
    let raw = server_settings::value(&conn, ORDER_KEY)
        .map_err(|e| PluginAdminError::Database(e.to_string()))?;
    let Some(raw) = raw else {
        return Ok(Vec::new());
    };
    match serde_json::from_str::<Vec<String>>(&raw) {
        Ok(files) => Ok(files),
        Err(e) => {
            crate::serverlog::warn(
                "plugin",
                format!("插件顺序解析失败，按默认顺序处理（{ORDER_KEY}）：{e}"),
            );
            Ok(Vec::new())
        }
    }
}

/// 保存拖拽出来的顺序（**整份列表**，不是增量），然后重扫 + 重建。
///
/// 允许**只提交一部分**（界面只拖了刮削那一栏，下载源没在列表里）：没被记录的
/// 文件按默认规则排在后面。但提交的文件名必须都真实存在 —— 不认识的名字多半是界面
/// 拿着旧清单，悄悄收下会写进一份永远对不上的顺序。
pub fn set_order(state: &AppState, files: Vec<String>) -> Result<PluginInventory, PluginAdminError> {
    if files.is_empty() {
        return Err(PluginAdminError::BadRequest("顺序不能是空列表".to_string()));
    }
    let registry = state.plugin_registry();
    let known: std::collections::BTreeSet<String> = registry
        .plugin_files()
        .into_iter()
        .chain(registry.provider_files())
        .collect();
    if let Some(unknown) = files.iter().find(|f| !known.contains(*f)) {
        return Err(PluginAdminError::BadRequest(format!(
            "插件目录里没有 {unknown}（清单刚变过？刷新后再拖一次）"
        )));
    }

    let json = serde_json::to_string(&files)
        .map_err(|e| PluginAdminError::Database(format!("序列化插件顺序失败：{e}")))?;
    {
        let conn = state
            .db
            .acquire()
            .map_err(|e| PluginAdminError::Database(e.to_string()))?;
        server_settings::set(&conn, ORDER_KEY, &json)
            .map_err(|e| PluginAdminError::Database(e.to_string()))?;
    }
    reload(state)?;
    inventory(state)
}

/// 当前清单快照（每个插件带上开关状态）。
pub fn inventory(state: &AppState) -> Result<PluginInventory, PluginAdminError> {
    let disabled = disabled_files(&state.db)?;
    let registry = state.plugin_registry();
    let dir = state.config.plugins.dir.clone();
    // 刮削与下载两条线都要列出来：只列 scrapers 的话，装了 yt-dlp 也看不见，
    // 开关自然也关不掉（实测就是这么漏的）。
    let loaded = registry
        .plugin_files()
        .into_iter()
        .zip(registry.plugins())
        .chain(registry.provider_files().into_iter().zip(registry.providers()))
        .map(|(file, plugin)| LoadedPlugin {
            file: file.clone(),
            meta: plugin.meta.clone(),
            enabled: !disabled.contains(&file),
        })
        .collect();
    Ok(PluginInventory {
        dir_exists: std::path::Path::new(&dir).is_dir(),
        dir: PathBuf::from(dir),
        loaded,
        skipped: registry.report().skipped.clone(),
    })
}

/// 重扫插件目录 + 按开关重建刮削执行器；返回本次加载报告。
///
/// 顺序有讲究：**先换登记表再重建** —— 若重建失败（理论上只有建不出插件工作目录
/// 这类情况，都已折进 report.skipped 而不会失败），至少目录快照是新的、界面能看到真相。
pub fn reload(state: &AppState) -> Result<LoadReport, PluginAdminError> {
    let registry = load(&state.config, &saved_order(&state.db)?);
    let report = registry.report().clone();
    state.replace_plugin_registry(registry);
    rebuild(state)?;
    Ok(report)
}

/// 打开或关掉一个插件（落库 + 立即重建），返回落库之后的清单快照。
///
/// 先校验文件名确实在当前清单里：否则会写进一条永远不会生效的开关行
/// （文件被删了、名字拼错了），而界面上看不出任何区别。
pub fn set_enabled(
    state: &AppState,
    file: &str,
    enabled: bool,
) -> Result<PluginInventory, PluginAdminError> {
    let known = state
        .plugin_registry()
        .report()
        .loaded
        .iter()
        .any(|name| name == file);
    if !known {
        return Err(PluginAdminError::NotFound {
            file: file.to_string(),
        });
    }

    {
        let conn = state
            .db
            .acquire()
            .map_err(|e| PluginAdminError::Database(e.to_string()))?;
        let key = format!("{DISABLED_PREFIX}{file}");
        let result = if enabled {
            server_settings::delete(&conn, &key).map(|_| ())
        } else {
            server_settings::set(&conn, &key, "1")
        };
        result.map_err(|e| PluginAdminError::Database(e.to_string()))?;
    }

    rebuild(state)?;
    inventory(state)
}

/// 按当前开关重建刮削执行器（换掉 [`AppState::scrape`] 槽位里的 runner）。
pub fn rebuild(state: &AppState) -> Result<(), PluginAdminError> {
    let disabled = disabled_files(&state.db)?;
    let registry = state.plugin_registry();
    let runner = build_runner(
        &state.db,
        &state.config,
        &state.self_write,
        &registry,
        &disabled,
    );
    state.replace_runner(runner);
    Ok(())
}

/// 按「注册表 + 开关」组装一把刮削执行器。
///
/// 启动时（[`AppState::new`]）与开关变更后（[`rebuild`]）走同一条路径，
/// 免得「开机时的插件表」和「改完开关后的插件表」两套规则漂移。
pub fn build_runner(
    db: &Arc<DbPool>,
    config: &Config,
    self_write: &Arc<SelfWriteRegistry>,
    registry: &PluginRegistry,
    disabled: &BTreeSet<String>,
) -> Arc<BatchRunner> {
    let plugins = enabled_plugins(registry, disabled);
    let service = ScrapeService::new(
        Arc::clone(db),
        plugins,
        config.scrape.clone(),
        Arc::clone(self_write),
        // 只入库模式下抓到的封面现在落 song_covers 表（2026-11-06），不再穿过缓存目录。
    );
    Arc::new(BatchRunner::new(Arc::new(service)))
}

/// 「已加载的插件表」减去「被关掉的」—— 纯函数，顺序原样保留。
///
/// `registry.plugins()` 与 `registry.report().loaded` 是**同序等长**的两份数据
/// （由 [`PluginRegistry::load`] 保证），所以这里按文件名配对即可。
fn enabled_plugins(registry: &PluginRegistry, disabled: &BTreeSet<String>) -> Vec<ScrapePlugin> {
    registry
        .report()
        .loaded
        .iter()
        .zip(registry.plugins())
        .filter(|(file, _)| !disabled.contains(*file))
        .map(|(_, plugin)| plugin.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin::registry::PluginRegistry;
    use crate::plugin::sandbox::SandboxConfig;
    use crate::watcher::test_support::TempDir;
    use std::path::Path;

    /// 造一份「目录里放着这几个插件」的注册表（真文件，清单是真解析出来的）。
    fn registry_with(dir: &Path, files: &[(&str, &str)]) -> PluginRegistry {
        for (name, body) in files {
            std::fs::write(dir.join(name), body).expect("写插件文件");
        }
        PluginRegistry::load(dir, SandboxConfig::default(), dir.join("work"), &[])
    }

    /// 一份最小可用的 scraper 插件文件（清单 + 什么都不做的脚本体）。
    fn scraper(name: &str) -> String {
        format!(
            "#!/usr/bin/env node\n// @music-robot\n// {{\"name\":\"{name}\",\"kind\":\"scraper\",\"protocol\":1}}\n// @end\n"
        )
    }

    #[test]
    fn enabled_plugins_drops_exactly_the_disabled_files_and_keeps_order() {
        let tmp = TempDir::new("plugin-admin-filter");
        let registry = registry_with(
            tmp.path(),
            &[
                ("10-a.js", &scraper("a")),
                ("20-b.js", &scraper("b")),
                ("30-c.js", &scraper("c")),
            ],
        );
        let names = |plugins: &[ScrapePlugin]| -> Vec<String> {
            plugins.iter().map(|p| p.meta.name.clone()).collect()
        };

        // 默认全开
        assert_eq!(
            names(&enabled_plugins(&registry, &BTreeSet::new())),
            vec!["a", "b", "c"]
        );

        // 关掉中间那个：顺序原样保留，只剩两个
        let disabled: BTreeSet<String> = ["20-b.js".to_string()].into_iter().collect();
        assert_eq!(names(&enabled_plugins(&registry, &disabled)), vec!["a", "c"]);

        // 全关 = 空表（刮削会每首失败，但这是用户自己选的）
        let all: BTreeSet<String> = ["10-a.js", "20-b.js", "30-c.js"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(enabled_plugins(&registry, &all).is_empty());

        // 关掉一个不存在的文件名不该影响任何东西
        let ghost: BTreeSet<String> = ["99-不存在.js".to_string()].into_iter().collect();
        assert_eq!(names(&enabled_plugins(&registry, &ghost)).len(), 3);
    }

    #[test]
    fn migrate_layout_moves_flat_plugins_into_kind_dirs() {
        let tmp = TempDir::new("plugin-migrate");
        let dir = tmp.path().to_path_buf();
        std::fs::write(dir.join("a.js"), scraper("a")).expect("写刮削插件");
        std::fs::write(
            dir.join("b.js"),
            "#!/usr/bin/env node\n// @music-robot\n// {\"name\":\"b\",\"kind\":\"provider\",\"protocol\":1}\n// @end\n",
        )
        .expect("写下载源插件");
        std::fs::write(dir.join("notes.txt"), "不是插件").expect("写杂文件");

        migrate_layout(&dir.to_string_lossy());

        assert!(
            dir.join("scraper").join("a.js").is_file(),
            "刮削插件要移进 scraper/a.js（单文件）"
        );
        assert!(
            dir.join("provider").join("b.js").is_file(),
            "下载源要移进 provider/b.js（单文件）"
        );
        assert!(!dir.join("a.js").exists(), "根目录不该再留一份");
        assert!(dir.join("notes.txt").is_file(), "解析不了的文件别动");

        // 幂等：再跑一次什么都不该变
        migrate_layout(&dir.to_string_lossy());
        assert!(dir.join("scraper").join("a.js").is_file());
    }
}
