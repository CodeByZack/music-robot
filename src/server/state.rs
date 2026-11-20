//! S14 · 应用状态（axum 的 State）。
//!
//! ## 为什么是 Arc + Clone
//!
//! axum 的 state 会在每个请求上被克隆一次，所以它必须 Clone 且廉价。这里所有字段
//! 都是 Arc<_>，克隆只加一次引用计数，不会复制连接池或配置。
//!
//! ## 同步阻塞服务的调用约定（重要）
//!
//! LibraryService::scan / ScrapeService 全是同步阻塞实现（std::fs + rusqlite），
//! 直接在 async handler 里调用会占死 tokio 的工作线程，请求一多就把运行时拖垮。
//!
//! 分两种：
//!   * **短**阻塞（一次查库 / 探活，毫秒级）→ tokio::task::spawn_blocking 包起来再
//!     await；
//!   * **长**任务（扫描 / 刮削，几秒到几分钟）→ 不能占 blocking 线程池，必须交给
//!     crate::server::jobs 的注册表，由它 spawn 独立 OS 线程（见 routes::jobs）。
//!
//! 完整理由与现成范例见 [crate::server] 模块头「同步阻塞服务的铁律」。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use crate::config::Config;
use crate::db::pool::DbPool;
use crate::plugin::PluginRegistry;
use crate::service::{BatchRunner, LibraryService, TagEditService};
use crate::watcher::SelfWriteRegistry;

use super::auto_scan::AutoScan;
use super::library_roots::{self, RootsSource};
use super::error::ApiError;
use super::jobs::JobRegistry;
use super::plugins;

/// 插件工作目录根的名字：落在系统临时目录下。
///
/// work_dir 是**一次插件调用内**的临时产物（池读完封面就删），所以不跟
/// `audio.cache_dir`（转码缓存）混在一起，也没有单独开配置项。
pub(crate) const PLUGIN_WORK_ROOT: &str = "music-robot-plugin-work";

/// 刮削执行器的**可替换槽位**。
///
/// 插件开关与「重新加载」要把整把执行器换掉（每个插件一个 worker 池，池是按
/// ScrapeService 构造时就定下来的），所以这里用一把读写锁包住 `Arc<BatchRunner>`：
/// * 读（每次触发刮削 / 单曲重刮）只做一次 Arc 克隆，锁的持有时间以纳秒计；
/// * 写只在开关变更 / 重载时发生。
///
/// 正在跑的批次拿的是旧 `Arc`，跑完自然释放；新批次拿新的。两类任务由 jobs 的单例锁
/// 保证不会同时跑，所以不存在「两个 runner 同时写库」的情况。
pub struct ScrapeSlot {
    runner: RwLock<Arc<BatchRunner>>,
}

impl ScrapeSlot {
    /// 用一把执行器初始化。
    pub fn new(runner: Arc<BatchRunner>) -> ScrapeSlot {
        ScrapeSlot {
            runner: RwLock::new(runner),
        }
    }

    /// 当前生效的执行器。
    ///
    /// 锁中毒（某线程持锁时 panic）不当作故障：里面就是一个 `Arc`，取出来照样能用。
    pub fn runner(&self) -> Arc<BatchRunner> {
        match self.runner.read() {
            Ok(guard) => Arc::clone(&guard),
            Err(poisoned) => Arc::clone(&poisoned.into_inner()),
        }
    }

    /// 换掉执行器（插件开关 / 重载走这里）。
    pub fn replace(&self, runner: Arc<BatchRunner>) {
        match self.runner.write() {
            Ok(mut guard) => *guard = runner,
            Err(poisoned) => *poisoned.into_inner() = runner,
        }
    }
}

/// 全局共享状态。
///
/// axum 每个请求都会 clone 一次 State，所以字段一律是 Arc<_>：克隆只加引用计数，
/// 不复制连接池 / 配置 / 服务。要加字段就在这里加。
#[derive(Clone)]
pub struct AppState {
    /// SQLite 连接池（所有仓库 / 服务共用同一份）。
    pub db: Arc<DbPool>,
    /// 生效配置（只读快照）。
    pub config: Arc<Config>,
    /// 曲库服务句柄。它自己是同步阻塞的，调用方式见模块级注释。
    pub library: Arc<LibraryService>,
    /// 后台长任务注册表：扫描 / 刮削的单例锁 + 状态快照。
    pub jobs: Arc<JobRegistry>,
    /// 批量刮削执行器（可热替换的槽位）。同步阻塞，调用方必须把它搬进独立 OS 线程
    /// （std::thread），**不要**用 spawn_blocking —— 见模块级注释。
    ///
    /// ⚠️ 别直接读这个字段：插件开关一变里面的 `Arc` 就换人了。取执行器一律用
    /// [`AppState::scrape_runner`]。
    pub scrape: Arc<ScrapeSlot>,
    /// 手工编辑标签（Web 端）。同步阻塞（读文件 / 写文件 / 落库），
    /// 调用方要 spawn_blocking —— 它比扫描轻得多，但确实是文件 IO。
    /// 与刮削**共用同一份 SelfWriteRegistry**：两边都是「我们自己写的」，
    /// 各搞一个的话 watcher 只会认其中一边。
    pub tag_edit: Arc<TagEditService>,
    /// 当前生效的插件注册表（`Arc<Mutex<_>>`：开关变更 / 重载会整份换掉）。
    ///
    /// 单独存一份的原因：刮削没工作时，「是没插件、还是插件全坏了」必须能一眼看到。
    /// 出口有三处：启动日志（带跳过原因，含路径）、GET /healthz 的 `plugins` 字段
    /// （公开端点，只给文件名与跳过数量，**不给原因**）、以及管理页面 `GET /api/plugins`。
    pub plugins: Arc<Mutex<PluginRegistry>>,
    /// 自写抑制注册表。**必须只有一份**：标签编辑与刮削都会写文件，各搞一个的话
    /// 两边都认不出对方写的文件。插件热重载时也复用它（换的是插件表，不是抑制表）。
    pub self_write: Arc<SelfWriteRegistry>,
    /// 定时刷新（自动扫描）的设置与账本。线程由 `serve` 启动，见 [`crate::server::auto_scan`]。
    pub auto_scan: Arc<AutoScan>,
    /// 「搜索下载」的实时进度（内存表，按请求 id）。进程重启就忘 —— 它描述的是
    /// 「此刻在干什么」，不是历史。见 [`crate::server::fetch_progress`]。
    pub fetch_progress: Arc<crate::server::fetch_progress::FetchTracker>,
    /// 库根是否已由**数据库**接管（true = DB 权威，配置那层只剩"首次种子"的历史意义）。
    ///
    /// 启动时按 [`library_roots::effective`] 的结果定；此后每次 [`AppState::set_roots`]
    /// 都置 true —— 写进库就必然接管了。用 `AtomicBool` 而不是 RwLock：它只回答一个是非题。
    roots_from_db: Arc<AtomicBool>,
}

impl AppState {
    /// 用连接池 + 配置组装状态（曲库服务从 storage 段构造，刮削执行器从 scrape 段构造）。
    ///
    /// **插件接线**：启动时扫 `plugins.dir`、解析每个文件的清单、按开关过滤后组装刮削
    /// 插件表交给 ScrapeService。此前这里传的是 `Vec::new()`，于是每一首歌都会落到
    /// ScrapeService 的「没有配置任何刮削插件」分支被标记 failed —— 刮削整体是死的。
    pub fn new(db: Arc<DbPool>, config: Arc<Config>) -> Self {
        // 库根：**数据库权威、配置只作首次种子**（见 `crate::server::library_roots`）。
        // 读失败（库坏了 / 还没迁移）不该让服务起不来 —— 退回配置里的值，并在日志里说清楚。
        let (roots, roots_source) = match library_roots::effective(&db, &config) {
            Ok(v) => v,
            Err(e) => {
                crate::serverlog::warn("library", format!("读库根失败，退回配置里的值：{e}"));
                (config.storage.library_roots.clone(), RootsSource::ConfigSeed)
            }
        };
        library_roots::warn_if_env_ignored(roots_source);
        let library = Arc::new(LibraryService::new(Arc::clone(&db), roots));
        // 扫描时把每首歌的内嵌封面抽出来落盘（`<cover_dir>/<song_id>.img`），
        // 之后 `/api/songs/{id}/cover` 直接读小文件，不必再解析音频。
        library.set_cover_dir(std::path::PathBuf::from(&config.audio.cover_dir));
        // 自写抑制窗口与 watcher 段共用同一个配置项，避免两处各写一套默认值。
        let self_write = Arc::new(SelfWriteRegistry::new(Duration::from_millis(
            config.watcher.self_write_suppress_ms,
        )));

        // 用户拖过的尝试顺序（没拖过 = 空，用默认顺序）。
        let order = plugins::saved_order(&db).unwrap_or_else(|e| {
            crate::serverlog::warn("plugin", format!("读插件顺序失败，按默认顺序处理：{e}"));
            Default::default()
        });
        let registry = plugins::load(&config, &order);
        // 开机就按开关过滤：上次关掉的插件不该因为重启又活了。
        let disabled = plugins::disabled_files(&db).unwrap_or_else(|e| {
            crate::serverlog::warn("plugin", format!("读插件开关失败，按「全部启用」处理：{e}"));
            Default::default()
        });
        let runner = plugins::build_runner(&db, &config, &self_write, &registry, &disabled);
        // 标签编辑服务与刮削共用同一份自写抑制表（两个 Arc 指同一个注册表）。
        let tag_edit = Arc::new(TagEditService::new(
            Arc::clone(&db),
            Arc::clone(&self_write),
        ));
        // 自动扫描的间隔从库里读（没有行 = 关闭）。线程不在这里起 —— 只有 serve 起。
        let auto_scan = Arc::new(AutoScan::load(&db));
        AppState {
            db,
            config,
            library,
            jobs: Arc::new(JobRegistry::new()),
            scrape: Arc::new(ScrapeSlot::new(runner)),
            tag_edit,
            plugins: Arc::new(Mutex::new(registry)),
            self_write,
            auto_scan,
            fetch_progress: Arc::new(crate::server::fetch_progress::FetchTracker::new()),
            roots_from_db: Arc::new(AtomicBool::new(roots_source == RootsSource::Database)),
        }
    }

    /// 生效库根的来源（给界面说人话用）。
    pub fn roots_source(&self) -> RootsSource {
        if self.roots_from_db.load(Ordering::Relaxed) {
            RootsSource::Database
        } else {
            RootsSource::ConfigSeed
        }
    }

    /// 换掉生效的库根（**只换内存**；落库由 [`crate::server::library_roots::save`] 先做）。
    pub fn set_roots(&self, roots: Vec<String>) {
        self.library.set_roots(roots);
        self.roots_from_db.store(true, Ordering::Relaxed);
    }

    /// 当前生效的刮削执行器（插件开关 / 重载会换掉它）。
    pub fn scrape_runner(&self) -> Arc<BatchRunner> {
        self.scrape.runner()
    }

    /// 换掉刮削执行器（由 [`crate::server::plugins`] 在开关变更 / 重载后调用）。
    pub fn replace_runner(&self, runner: Arc<BatchRunner>) {
        self.scrape.replace(runner);
    }

    /// 当前插件注册表的副本（含加载报告）。
    pub fn plugin_registry(&self) -> PluginRegistry {
        match self.plugins.lock() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    /// 换掉插件注册表（重载时先落快照、再重建执行器，见 `plugins::reload`）。
    pub fn replace_plugin_registry(&self, registry: PluginRegistry) {
        match self.plugins.lock() {
            Ok(mut guard) => *guard = registry,
            Err(poisoned) => *poisoned.into_inner() = registry,
        }
    }

    /// 健康检查用的数据库探活：借一条连接执行 SELECT 1。
    ///
    /// 同步阻塞（会等连接、会读磁盘），async 上下文里必须 spawn_blocking。
    /// 失败一律折叠成 503 + 通用中文：不把连接池 / SQLite 的原始报错透给客户端。
    pub fn probe_db(&self) -> Result<(), ApiError> {
        if let Err(detail) = self.probe_db_inner() {
            crate::serverlog::warn("db", format!("健康检查：数据库探活失败：{detail}"));
            return Err(ApiError::service_unavailable("数据库暂时不可用"));
        }
        Ok(())
    }

    /// 探活的实现：把不同类型的错误统一成字符串（这里只用于日志）。
    fn probe_db_inner(&self) -> Result<(), String> {
        let conn = self.db.acquire().map_err(|e| e.to_string())?;
        conn.query_row("SELECT 1", [], |row| row.get::<_, i64>(0))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}
