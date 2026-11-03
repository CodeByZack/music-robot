//! 定时刷新：**不做文件监听**，按固定间隔自己跑一遍扫描。
//!
//! ## 为什么不是 inotify / notify（2026-10-16 用户拍板）
//!
//! 曲库目录的增量监听（`src/watcher/`，S7 主循环 + 18 用例）**组件已做完但没接线**。
//! 接上它需要把「自动写库」交给一个从未在真实环境跑过的链路（自写抑制 TTL 是有损的，
//! 只有单测覆盖）。用户明确说：先不做监听，**定时刷新或者手动刷新就够了**。
//! 于是这里只做「每隔 N 分钟自己扫一次」—— 语义弱得多，但行为可预测：
//! 扫的是磁盘现状，不依赖事件、不依赖 TTL、不会把标签写回误判成新增文件。
//!
//! 手动刷新早就有：设置 → 音乐库 →「开始扫描」（`POST /api/scan`）。
//!
//! ## 线程与锁
//!
//! 扫描是长阻塞任务，**不能在 tokio 运行时里跑**（见 [`crate::server`] 的铁律）。
//! 定时器自己就是一个独立 OS 线程（`serve` 启动时 spawn 一次），在本线程里同步跑扫描。
//! 这样最简单：跑的时候它本来也没别的事干。
//!
//! 单例锁仍走 [`JobRegistry`]：定时器与手动触发共用同一把 —— 谁先抢到谁跑，
//! 另一个拿 [`AlreadyRunning`]。定时器遇到「已经在跑」时**跳过这一拍**（不报错、不排队），
//! 否则一次手动全盘扫描就会在它后面堆一长串重复扫描。
//!
//! ## 间隔存哪
//!
//! `server_settings` 表里的 `scan.auto_interval_minutes`（0 = 关闭）。
//! **不写配置文件** —— 与「库根只读展示」同一个理由：环境变量 / CLI 优先于 config.json，
//! 界面代写文件会出现「看着成功了、重启没变化」。存数据库则是权威的、重启后仍生效。
//! 内存里另存一份供定时器读取（[`AutoScan::interval_minutes`]），改完立刻生效。

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::db::pool::DbPool;
use crate::db::repos::server_settings;
use crate::service::{LibraryService, ScanReport};

use super::jobs::{
    AlreadyRunning, Counters, JobGuard, JobKind, JobOutcome, JobStatus, ProgressSource,
};
use super::state::AppState;

/// 间隔设置在 `server_settings` 里的键。
pub const INTERVAL_KEY: &str = "scan.auto_interval_minutes";

/// 间隔上限（分钟）= 24 小时。再长就不该叫「定时刷新」了。
pub const MAX_INTERVAL_MINUTES: u64 = 24 * 60;

/// 定时器的心跳周期（秒）。间隔的最小单位是分钟，所以 5 秒足够准。
const TICK: Duration = Duration::from_secs(5);

/// 定时刷新的共享状态：设置 + 最近一次自动扫描的账。
///
/// 全部字段都在内存里，只有**间隔**落库：重启后「上次跑没跑过」本来就是未知的，
/// 编一个时间出来比留空更糟（界面上写「还没跑过」是实话）。
#[derive(Debug)]
pub struct AutoScan {
    /// 间隔（分钟，0 = 关闭）
    interval_minutes: AtomicU64,
    /// 定时器线程是否已在跑（只有 `serve` 会启动它；测试与一次性命令里是 false）
    started: AtomicBool,
    /// 上次自动扫描结束时刻（Unix 毫秒，0 = 从没跑过）
    last_finished_at: AtomicU64,
    /// 上次自动扫描是否成功（仅在 last_finished_at != 0 时有意义）
    last_ok: AtomicBool,
    /// 下次预定的自动扫描时刻（Unix 毫秒，0 = 未排期 / 已关闭）
    next_run_at: AtomicU64,
    /// 上次自动扫描的结果摘要（中文，直接来自 `ScanReport`）
    last_message: Mutex<Option<String>>,
}

impl AutoScan {
    /// 从数据库读间隔（读不到 / 读失败都当 0 = 关闭）。
    pub fn load(db: &DbPool) -> AutoScan {
        let minutes = read_interval(db).unwrap_or_else(|e| {
            crate::serverlog::warn("scan", format!("读自动扫描间隔失败，按「关闭」处理：{e}"));
            0
        });
        AutoScan::with_interval(minutes)
    }

    /// 指定间隔构造（测试直接调）。
    pub fn with_interval(minutes: u64) -> AutoScan {
        AutoScan {
            interval_minutes: AtomicU64::new(minutes),
            started: AtomicBool::new(false),
            last_finished_at: AtomicU64::new(0),
            last_ok: AtomicBool::new(true),
            next_run_at: AtomicU64::new(0),
            last_message: Mutex::new(None),
        }
    }

    /// 当前间隔（分钟，0 = 关闭）。
    pub fn interval_minutes(&self) -> u64 {
        self.interval_minutes.load(Ordering::SeqCst)
    }

    /// 是否已排期 / 已关闭。
    pub fn is_enabled(&self) -> bool {
        self.interval_minutes() > 0
    }

    /// 定时器线程是否已启动。
    pub fn is_started(&self) -> bool {
        self.started.load(Ordering::SeqCst)
    }

    /// 上次自动扫描结束时刻（Unix 毫秒，0 = 从没跑过）。
    pub fn last_finished_at(&self) -> u64 {
        self.last_finished_at.load(Ordering::SeqCst)
    }

    /// 上次自动扫描是否成功。
    pub fn last_ok(&self) -> bool {
        self.last_ok.load(Ordering::SeqCst)
    }

    /// 下次预定时刻（Unix 毫秒，0 = 未排期）。
    pub fn next_run_at(&self) -> u64 {
        self.next_run_at.load(Ordering::SeqCst)
    }

    /// 上次自动扫描的结果摘要。
    pub fn last_message(&self) -> Option<String> {
        match self.last_message.lock() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    /// 改间隔（0 = 关闭）并立刻重排下一次；调用方负责落库。
    pub fn set_interval(&self, minutes: u64) {
        self.interval_minutes.store(minutes, Ordering::SeqCst);
        if minutes == 0 {
            self.next_run_at.store(0, Ordering::SeqCst);
        } else {
            self.next_run_at
                .store(now_ms() + minutes * 60_000, Ordering::SeqCst);
        }
    }

    /// 记一次结果。
    fn mark_finished(&self, ok: bool, message: Option<String>) {
        self.last_finished_at.store(now_ms(), Ordering::SeqCst);
        self.last_ok.store(ok, Ordering::SeqCst);
        match self.last_message.lock() {
            Ok(mut guard) => *guard = message,
            Err(poisoned) => *poisoned.into_inner() = message,
        }
        let minutes = self.interval_minutes();
        let next = if minutes == 0 {
            0
        } else {
            now_ms() + minutes * 60_000
        };
        self.next_run_at.store(next, Ordering::SeqCst);
    }

    /// 到点了没有。关闭状态下永远不到点。
    fn is_due(&self, now: u64) -> bool {
        let next = self.next_run_at();
        self.is_enabled() && next != 0 && now >= next
    }
}

/// 启动定时器线程（幂等：已经启动过就什么都不做）。
///
/// **只有 `serve` 调用它** —— 一次性命令与测试里不该冒出后台线程。
pub fn spawn(state: AppState) -> Arc<AutoScan> {
    let handle = Arc::clone(&state.auto_scan);
    if handle.started.swap(true, Ordering::SeqCst) {
        return handle;
    }
    // 开机时若已启用，先把第一次排期算出来（否则要等到第一次「到点」才动）
    if handle.is_enabled() {
        handle.set_interval(handle.interval_minutes());
    }
    let thread_handle = Arc::clone(&handle);
    let spawned = thread::Builder::new()
        .name("auto-scan".to_string())
        .spawn(move || run_loop(state, thread_handle));
    if let Err(e) = spawned {
        // 起不来不该让服务挂掉：手动扫描照常可用，如实报一行。
        crate::serverlog::error("scan", format!("自动扫描线程启动失败，定时刷新不可用：{e}"));
    } else if handle.is_enabled() {
        crate::serverlog::info(
            "scan",
            format!("自动扫描已启用：每 {} 分钟一次", handle.interval_minutes()),
        );
    }
    handle
}

/// 定时器主循环：醒来 → 看有没有到点 → 到点就扫一遍。
fn run_loop(state: AppState, handle: Arc<AutoScan>) {
    loop {
        thread::sleep(TICK);
        if !handle.is_due(now_ms()) {
            continue;
        }
        let (guard, progress) = match claim_scan(&state) {
            Ok(claimed) => claimed,
            Err(active) => {
                // 手动扫描（或上一次自动扫描）还在跑：跳过这一拍，不排队。
                crate::serverlog::info(
                    "scan",
                    format!(
                        "自动扫描这一拍跳过：已经有扫描在跑（批次 {}）",
                        active.batch_id
                    ),
                );
                reschedule(&handle, now_ms());
                continue;
            }
        };
        crate::serverlog::info("scan", format!("自动扫描开始（批次 {}）", guard.batch_id()));
        let outcome = run_scan(guard, Arc::clone(&state.library), progress);
        let ok = outcome.status == JobStatus::Done;
        match (&outcome.message, ok) {
            (Some(message), true) => {
                crate::serverlog::info("scan", format!("自动扫描完成：{message}"))
            }
            (Some(message), false) => {
                crate::serverlog::warn("scan", format!("自动扫描失败：{message}"))
            }
            (None, _) => crate::serverlog::info("scan", "自动扫描完成（无摘要）"),
        }
        handle.mark_finished(ok, outcome.message.clone());

        // 自动扫描也会带出新歌 —— 同样要把它们送去刮削。
        // 放在 mark_finished 之后：先让扫描状态落定，再起刮削线程。
        if ok {
            crate::server::routes::jobs::scrape_pending_in_background(&state);
        }
    }
}

/// 把下一次排到「从现在起再等一个间隔」。
fn reschedule(handle: &AutoScan, now: u64) {
    let minutes = handle.interval_minutes();
    if minutes > 0 {
        handle.next_run_at.store(now + minutes * 60_000, Ordering::SeqCst);
    }
}

/// 抢扫描的单例锁（定时器与 `POST /api/scan` 共用同一把）。
pub fn claim_scan(state: &AppState) -> Result<(JobGuard, Arc<ScanProgress>), AlreadyRunning> {
    // ⚠️ 这里以前传 None —— 「没有实时进度源」。后果是查询接口在整个扫描期间
    // 都返回 done=0，任务结束时 mark_finished 一次性写进最终值，
    // 界面上就是「卡在 0，然后突然 64/64」（2026-10-23 用户报的）。
    // 刮削那边一直有 ProgressSource，扫描这边漏了。
    let progress = Arc::new(ScanProgress::default());
    let source: Arc<dyn ProgressSource> = Arc::clone(&progress) as Arc<dyn ProgressSource>;
    state
        .jobs
        .try_start(JobKind::Scan, Some(source))
        .map(|guard| (guard, progress))
}

/// 扫描的实时进度：只记「已经走到第几个文件」。
///
/// **total 保持 0**：目录是流式遍历的，开始前不知道有多少首。填一个猜的总数
/// 会让进度条乱跳；0 让界面显示「已扫描 N 首」+ 不确定态，这是诚实的。
#[derive(Default)]
pub struct ScanProgress {
    seen: AtomicUsize,
    total: AtomicUsize,
}

impl ProgressSource for ScanProgress {
    fn counters(&self) -> Counters {
        Counters {
            total: self.total.load(Ordering::Relaxed),
            done: self.seen.load(Ordering::Relaxed),
            failed: 0,
            skipped: 0,
        }
    }
}

/// 跑一次扫描并收敛成任务结果（同步阻塞；调用方负责线程）。
pub fn run_scan(
    guard: JobGuard,
    library: Arc<LibraryService>,
    progress: Arc<ScanProgress>,
) -> JobOutcome {
    use crate::service::library::ScanProgressHook;
    let hook = ScanProgressHook {
        on_total: &|total| {
            progress.total.store(total, Ordering::Relaxed);
        },
        on_file: &|| {
            progress.seen.fetch_add(1, Ordering::Relaxed);
        },
    };
    guard.run_catching_panic(move || match library.scan_with_progress(Some(&hook)) {
        Ok(report) => JobOutcome::done(scan_counters(&report), Some(report.to_string())),
        Err(e) => JobOutcome::failed(e.to_string()),
    })
}

/// 扫描报告 → 任务计数。
///
/// **原先在 `routes::jobs` 里**（`POST /api/scan` 用），定时器要复用同一份口径，
/// 所以搬到这里：两处各写一套的话，「自动扫描跑完的计数」和「手动扫描的计数」
/// 迟早会不一样，而它们在界面上是同一个进度条。
pub fn scan_counters(report: &ScanReport) -> Counters {
    Counters {
        total: report.files_seen,
        done: report.added + report.updated + report.restored,
        failed: report.tag_failed + report.io_failed + report.db_failed,
        skipped: report.skipped + report.deduped,
    }
}

/// 当前 Unix 毫秒（0 表示系统时钟早于 1970 这种不可能的情况）。
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 读数据库里的间隔；没有行 / 不是数字 / 超上限都收敛成合法值。
pub fn read_interval(db: &DbPool) -> Result<u64, String> {
    let conn = db.acquire().map_err(|e| e.to_string())?;
    let raw = server_settings::value(&conn, INTERVAL_KEY).map_err(|e| e.to_string())?;
    Ok(parse_interval(raw.as_deref()))
}

/// 写数据库里的间隔（调用方负责校验范围）。
pub fn write_interval(db: &DbPool, minutes: u64) -> Result<(), String> {
    let conn = db.acquire().map_err(|e| e.to_string())?;
    server_settings::set(&conn, INTERVAL_KEY, &minutes.to_string()).map_err(|e| e.to_string())
}

/// 「扫描结束后自动刮削」的落库键。跟间隔一样存在 server_settings 里，
/// 不写配置文件 —— 配置优先级是 CLI > 环境变量 > config.json，
/// 界面代写文件会出现「看着成功了、重启没变化」。
pub const AFTER_SCAN_KEY: &str = "scrape.after_scan";

/// 读「扫描后自动刮削」。没存过就用配置里的默认值（默认开）。
pub fn read_after_scan(db: &DbPool, default: bool) -> bool {
    let Ok(conn) = db.acquire() else { return default };
    match server_settings::value(&conn, AFTER_SCAN_KEY) {
        Ok(Some(raw)) => match raw.trim() {
            "1" | "true" => true,
            "0" | "false" => false,
            _ => default,
        },
        _ => default,
    }
}

/// 写「扫描后自动刮削」。
pub fn write_after_scan(db: &DbPool, on: bool) -> Result<(), String> {
    let conn = db.acquire().map_err(|e| e.to_string())?;
    server_settings::set(&conn, AFTER_SCAN_KEY, if on { "1" } else { "0" })
        .map_err(|e| e.to_string())
}

/// 把存下来的字符串解析成合法间隔：缺失 / 非数字 / 超上限一律回落到默认值。
///
/// **不报错**：这一列是运维设置，坏值（手工改库、老版本写的）不该让服务起不来，
/// 关掉定时刷新（0）是唯一安全的兜底。
pub fn parse_interval(raw: Option<&str>) -> u64 {
    let Some(text) = raw else {
        return 0;
    };
    match text.trim().parse::<u64>() {
        Ok(minutes) if minutes <= MAX_INTERVAL_MINUTES => minutes,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_interval_falls_back_to_off_instead_of_failing() {
        assert_eq!(parse_interval(None), 0, "没有设置 = 关闭");
        assert_eq!(parse_interval(Some("30")), 30);
        assert_eq!(parse_interval(Some(" 15 ")), 15, "容忍两侧空白");
        assert_eq!(parse_interval(Some("0")), 0, "0 是合法的「关闭」");
        assert_eq!(parse_interval(Some("1440")), 1440, "正好 24 小时");
        assert_eq!(parse_interval(Some("1441")), 0, "超上限回落到关闭");
        assert_eq!(parse_interval(Some("abc")), 0, "坏值回落到关闭");
        assert_eq!(parse_interval(Some("-5")), 0, "负数回落到关闭");
        assert_eq!(parse_interval(Some("")), 0);
    }

    #[test]
    fn interval_change_reschedules_and_off_clears_the_schedule() {
        let scan = AutoScan::with_interval(0);
        assert!(!scan.is_enabled());
        assert_eq!(scan.next_run_at(), 0);

        scan.set_interval(10);
        assert!(scan.is_enabled());
        assert_eq!(scan.interval_minutes(), 10);
        let next = scan.next_run_at();
        assert!(next > now_ms(), "开启后应排到未来：{next}");
        assert!(!scan.is_due(now_ms()), "还没到点");
        assert!(scan.is_due(next), "到点了");

        scan.set_interval(0);
        assert_eq!(scan.next_run_at(), 0, "关闭要把排期清掉");
        assert!(!scan.is_due(u64::MAX), "关闭状态下永远不该到点");
    }

    #[test]
    fn marking_a_run_records_the_result_and_rearms_the_next_one() {
        let scan = AutoScan::with_interval(5);
        assert_eq!(scan.last_finished_at(), 0, "还没跑过");

        scan.mark_finished(true, Some("遍历 3 个文件，新增 1".to_string()));
        assert!(scan.last_finished_at() > 0);
        assert!(scan.last_ok());
        assert_eq!(
            scan.last_message().as_deref(),
            Some("遍历 3 个文件，新增 1")
        );
        assert!(
            scan.next_run_at() > scan.last_finished_at(),
            "下一次应排在上次结束之后"
        );

        // 关闭之后跑完不再排期（界面显示「已关闭」，而不是一个假的下一次）
        scan.set_interval(0);
        scan.mark_finished(false, Some("库根不存在".to_string()));
        assert_eq!(scan.next_run_at(), 0);
        assert!(!scan.last_ok());
    }
}

#[cfg(test)]
mod scan_progress_tests {
    use super::*;
    use crate::server::jobs::JobRegistry;

    /// 回归：扫描运行中就能读到「已经走到第几个文件」。
    ///
    /// 修复前 `claim_scan` 传的是 `None`（没有进度源），`done` 整个扫描期间恒为 0，
    /// 直到 `mark_finished` 一次性写入最终值 —— 界面上就是「卡在 0 然后突然全完成」
    /// （2026-10-23 用户报的）。这条用例就是钉住那个行为。
    #[test]
    fn scan_reports_live_progress_before_finishing() {
        let registry = Arc::new(JobRegistry::new());
        let progress = Arc::new(ScanProgress::default());
        // 直接用 registry 起一个带进度源的任务（不跑真扫描，只验管道）
        let source: Arc<dyn ProgressSource> = Arc::clone(&progress) as Arc<dyn ProgressSource>;
        let guard = registry
            .try_start(JobKind::Scan, Some(source))
            .expect("起任务");
        let id = guard.batch_id().to_string();

        assert_eq!(registry.get(&id).expect("有任务").counters.done, 0, "刚开始是 0");

        // 模拟扫描循环走了 7 个文件
        for _ in 0..7 {
            progress.seen.fetch_add(1, Ordering::Relaxed);
        }

        let live = registry.get(&id).expect("有任务");
        assert_eq!(live.counters.done, 7, "任务没结束也要能读到实时进度");
        assert_eq!(live.counters.total, 0, "总数未知时留 0（流式遍历，没预先数过）");
        assert_eq!(live.status, JobStatus::Running);

        // 收尾后落到最终值，并且不再随进度源变化
        let outcome = JobOutcome::done(
            Counters { total: 9, done: 9, failed: 0, skipped: 0 },
            None,
        );
        guard.run_catching_panic(move || outcome);

        let after = registry.get(&id).expect("有任务");
        assert_eq!(after.counters.done, 9);
        assert_eq!(after.status, JobStatus::Done);
    }

    /// **这条才是真正的回归**：`claim_scan` 必须把进度源挂到任务上。
    ///
    /// 前两条只验管道能通；这条会在「传 None」的旧代码上失败 —— 也就是这次 bug 本身。
    #[test]
    fn claim_scan_attaches_a_live_progress_source() {
        use crate::config::Config;
        use crate::db::pool::DbPool;

        let (pool, _temp) = DbPool::open_temp("scan-progress").expect("建临时库");
        let state = AppState::new(Arc::new(pool), Arc::new(Config::defaults()));
        let (guard, progress) = claim_scan(&state).expect("起扫描任务");

        progress.seen.fetch_add(3, Ordering::Relaxed);
        let live = state.jobs.get(guard.batch_id()).expect("有任务");
        assert_eq!(
            live.counters.done, 3,
            "claim_scan 没把进度源挂上，done 会一直是 0 —— 界面就是「卡在 0 然后突然全完成」"
        );
    }

    /// 对照：没有进度源时计数恒为 0 —— 这正是修复前的行为，留着当反例。
    #[test]
    fn without_a_progress_source_counters_stay_zero() {
        let registry = Arc::new(JobRegistry::new());
        let guard = registry.try_start(JobKind::Scan, None).expect("起任务");
        let id = guard.batch_id().to_string();
        let live = registry.get(&id).expect("有任务");
        assert_eq!(live.counters.done, 0);
        assert_eq!(live.counters.total, 0);
    }
}