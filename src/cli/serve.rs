//! serve 子命令 —— 启动 HTTP 服务（前台运行）。
//!
//! ## 为什么这里自己建 tokio 运行时
//!
//! `cli::run` 是一个**同步**的纯函数（返回退出码、不起子进程、不 async），
//! read / write / blank / scan / doctor / wash 六个命令都靠这个性质被测试直接调用。
//! 为了一个 serve 把整条链改成 async 得不偿失，所以这里用 `Runtime::block_on`
//! 把异步的 `server::run` 桥接成同步调用 —— 异步只存在于这一层里面。

use std::path::Path;
use std::sync::Arc;

use crate::cli::args::{parse_args, wants_help, ParsedArgs, UsageError};
use crate::cli::io::CommandIO;
use crate::config::Config;
use crate::db::{migrations, pool::DbPool};
use crate::server::{self, AppState};

pub const SERVE_USAGE: &str = r#"用法: music-robot serve [options]

启动 HTTP 服务（前台运行；Ctrl-C 或 SIGTERM 优雅退出）。

选项:
  --host <host>     监听地址（覆盖配置里的 server.host）
  --port <port>     监听端口（覆盖配置里的 server.port；0 = 由内核分配）
  --config <path>   配置文件路径（不传则用内置默认值 + MR_* 环境变量）

退出码: 0 = 正常关闭；1 = 启动/配置/迁移失败；2 = 用法错误"#;

/// 取单值 flag：没出现 → None；重复出现 → 用法错误。
fn flag_value(parsed: &ParsedArgs, name: &str) -> Result<Option<String>, UsageError> {
    match parsed.flags.get(name) {
        Some(f) => f.single(name),
        None => Ok(None),
    }
}

/// 首次启动生成 JWT 密钥并落盘（`<数据根>/jwt.secret`，权限 0600）。
///
/// 为什么要有这一段：单二进制交付时，让用户先去 export MR_JWT_SECRET 才能注册账号，
/// 等于「能下载、不能使用」。所以环境变量没给就自己生成一个，之后一直复用。
/// 返回 `None` = 用户显式给了密钥，没碰磁盘；`Some(path)` = 读的或新写的那个文件。
fn ensure_jwt_secret(cfg: &mut Config) -> Result<Option<std::path::PathBuf>, String> {
    if !cfg.server.jwt_secret.trim().is_empty() {
        return Ok(None);
    }
    // 密钥跟数据库同一个目录：数据根搬走时它一起走。
    let dir = Path::new(&cfg.database.path)
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    let path = dir.join("jwt.secret");

    if let Ok(existing) = std::fs::read_to_string(&path) {
        let trimmed = existing.trim();
        if !trimmed.is_empty() {
            cfg.server.jwt_secret = trimmed.to_string();
            return Ok(Some(path));
        }
    }

    let secret = random_secret();
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("数据目录建不出来（{}）：{e}", dir.display()))?;
    std::fs::write(&path, format!("{secret}\n"))
        .map_err(|e| format!("写不了密钥文件（{}）：{e}", path.display()))?;
    // 只有本用户能读。失败不致命，继续启动。
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    cfg.server.jwt_secret = secret;
    Ok(Some(path))
}

/// 32 字节随机数转 hex。优先 `/dev/urandom`；读不到就退回 sha256(时间 + pid)。
///
/// 不用 rand 是为了不新增依赖：`/dev/urandom` 在 macOS / Linux 上都有，
/// 而退路用的 sha2 本来就是依赖（口令哈希那条线）。
fn random_secret() -> String {
    use sha2::{Digest, Sha256};
    use std::io::Read;

    let mut bytes = [0u8; 32];
    let from_os = std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .is_ok();
    if !from_os {
        let mut hasher = Sha256::new();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        hasher.update(now.to_le_bytes());
        hasher.update(std::process::id().to_le_bytes());
        hasher.update(bytes);
        bytes.copy_from_slice(&hasher.finalize());
    }
    let mut out = String::with_capacity(64);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}
pub fn run_serve(argv: &[&str], io: &dyn CommandIO) -> Result<i32, UsageError> {
    if wants_help(argv) {
        io.log(SERVE_USAGE);
        return Ok(0);
    }
    let parsed = parse_args(argv)?;
    parsed.reject_unknown(
        &["host", "port", "config"],
        "serve 支持: --host / --port / --config",
    )?;
    if !parsed.positionals.is_empty() {
        io.error("serve 不接受位置参数\n");
        io.error(SERVE_USAGE);
        return Ok(2);
    }

    // ── 1) 配置：内置默认值 → 文件 → 环境变量 → 命令行（后者覆盖前者）──
    let mut cfg = match flag_value(&parsed, "config")? {
        Some(path) => match Config::load(Path::new(&path)) {
            Ok(c) => c,
            Err(e) => {
                io.error(&format!("配置文件加载失败：{e}"));
                return Ok(1);
            }
        },
        None => Config::defaults(),
    };
    // `.env` 兜底：dotenvy 从当前目录**及其父目录**找 `.env` 并注入进程环境，
    // 且**不覆盖已存在的变量** —— 正好就是「真环境变量优先」的语义。
    // 找不到 `.env` 是常态（全新克隆就没有），不算错误。
    if let Ok(path) = dotenvy::dotenv() {
        io.log(&format!("已加载 .env：{}", path.display()));
    }
    if let Err(e) = cfg.apply_env(&|k| std::env::var(k).ok()) {
        io.error(&format!("环境变量配置有误：{e}"));
        return Ok(1);
    }
    if let Some(host) = flag_value(&parsed, "host")? {
        cfg.server.host = host;
    }
    if let Some(port) = flag_value(&parsed, "port")? {
        match port.parse::<u16>() {
            Ok(n) => cfg.server.port = n,
            Err(_) => {
                io.error(&format!("--port 必须是 0..65535 的整数，实际：{port}"));
                return Ok(2);
            }
        }
    }
    if let Err(e) = cfg.validate() {
        io.error(&format!("配置校验失败：{e}"));
        return Ok(1);
    }

    // ── 2) 日志：先初始化，之后所有输出都走它（写文件 + 回显 stderr）──
    // 级别已在 validate 里校验过，解析不会失败；仍不 unwrap，退回 info 兜底。
    let log_level = crate::serverlog::Level::parse(&cfg.log.level)
        .unwrap_or(crate::serverlog::Level::Info);
    match crate::serverlog::init(Path::new(&cfg.log.dir), log_level, cfg.log.keep_days) {
        Ok(path) => crate::serverlog::info("server", format!("日志写入 {}", path.display())),
        Err(e) => io.error(&format!(
            "日志目录不可用（{}）：{e} —— 日志只回显终端，不落盘",
            cfg.log.dir
        )),
    }
    crate::serverlog::info(
        "server",
        format!("music-robot v{} 启动", env!("CARGO_PKG_VERSION")),
    );
    crate::serverlog::info(
        "server",
        format!(
            "配置：曲库根 {:?} · 数据库 {} · 缓存 {} · 插件目录 {} · 日志级别 {}",
            cfg.storage.library_roots,
            cfg.database.path,
            cfg.audio.cache_dir,
            cfg.plugins.dir,
            cfg.log.level
        ),
    );

    // ── 2.5) 零配置兜底：JWT 密钥（没给就生成）+ ffmpeg 探测（没有就降级）──
    match ensure_jwt_secret(&mut cfg) {
        Ok(Some(path)) => crate::serverlog::info(
            "server",
            format!("JWT 密钥：{}（自动生成 / 复用，仅本用户可读）", path.display()),
        ),
        Ok(None) => {}
        Err(e) => {
            io.error(&format!("JWT 密钥准备失败：{e}"));
            return Ok(1);
        }
    }

    // 插件目录：不存在就建好 —— 用户拿到单二进制后，第一件事是把插件丢进去。
    if !Path::new(&cfg.plugins.dir).is_dir() {
        match std::fs::create_dir_all(&cfg.plugins.dir) {
            Ok(()) => crate::serverlog::info(
                "plugin",
                format!("已建插件目录 {}（把插件丢进去，重启或点重新加载即可）", cfg.plugins.dir),
            ),
            Err(e) => crate::serverlog::warn(
                "plugin",
                format!("建不了插件目录 {}：{e}", cfg.plugins.dir),
            ),
        }
    }

    // 老布局（插件平铺在根目录）一次性搬进 scraper/ 与 provider/。
    crate::server::plugins::migrate_layout(&cfg.plugins.dir);
    // 上次没传完的目录上传草稿：留着只会占磁盘。
    crate::server::plugin_admin::purge_drafts(std::path::Path::new(&cfg.plugins.dir));

    // ffmpeg 是**可选**的：没有它只是不能转码 / 探测时长，库和服务照常。
    let ffmpeg_ok = std::process::Command::new(&cfg.audio.ffmpeg_path)
        .arg("-version")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !ffmpeg_ok {
        crate::serverlog::warn(
            "audio",
            "没找到 ffmpeg：转码与时长探测不可用（其余功能正常；装上后重启即可）".to_string(),
        );
    }

    // 库根不存在**不算错**（外接盘没挂上时还得能启动），但必须吼一声。
    // 否则用户看到的是「scan 完成：遍历 0」、库永远空的，而日志里一个字都没有 ——
    // 2026-10-02 实测：env.example 原来写「不存在会直接启动失败」，其实根本不会。
    for root in &cfg.storage.library_roots {
        if !std::path::Path::new(root).is_dir() {
            crate::serverlog::warn(
                "server",
                format!("曲库根不存在或不是目录，扫描会整根跳过（库会是空的）：{root}"),
            );
        }
    }

    // ── 3) 启动维护：清一次过期的转码缓存 ──
    // 只在这一刻清，**不是**每次转码都清、也没有定时任务：清理是尽力而为的磁盘治理，
    // 常驻期反复扫目录只会白耗 IO。删除判据（为什么不会误删用户文件）见
    // crate::audio::transcode::prune_cache。
    let pruned = crate::audio::transcode::prune_cache(
        Path::new(&cfg.audio.cache_dir),
        cfg.audio.cache_expiry_days,
        std::time::SystemTime::now(),
    );
    if pruned.removed > 0 || pruned.failed > 0 {
        crate::serverlog::info(
            "cache",
            format!(
                "转码缓存清理：删除 {} 个过期文件，保留 {} 个，{} 个删不掉（目录 {}）",
                pruned.removed, pruned.kept, pruned.failed, cfg.audio.cache_dir
            ),
        );
    }

    // ── 4) 数据库 ──
    // 先把父目录建出来：默认路径是 ~/.local/share/music-robot/music.db，
    // 首次部署时那个目录并不存在，SQLite 不会替我们建，直接开库会失败。
    if let Some(parent) = Path::new(&cfg.database.path).parent() {
        // 空 parent（纯文件名）时 create_dir_all("") 会报错，跳过即可
        if !parent.as_os_str().is_empty() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                io.error(&format!("创建数据库目录失败（{}）：{e}", parent.display()));
                return Ok(1);
            }
        }
    }
    let pool = match DbPool::new(&cfg.database.path) {
        Ok(p) => p,
        Err(e) => {
            io.error(&format!("打开数据库失败（{}）：{e}", cfg.database.path));
            return Ok(1);
        }
    };
    // 迁移必须先跑：否则 /healthz 的 SELECT 1 能过，业务查询却因缺表而炸。
    {
        let mut conn = match pool.acquire() {
            Ok(c) => c,
            Err(e) => {
                io.error(&format!("从连接池取连接失败：{e}"));
                return Ok(1);
            }
        };
        // 2026-11-15 起没有迁移机制：直接按最新结构建表（IF NOT EXISTS，可重复）。
        match migrations::apply(&mut conn) {
            Ok(report) => {
                if report.changed() {
                    crate::serverlog::info("db", "数据库结构已建好（新建库）");
                }
            }
            Err(e) => {
                io.error(&format!("建表失败：{e}"));
                return Ok(1);
            }
        }
    }

    // ── 5) 起服务（异步只活在这一层里面）──
    let state = AppState::new(Arc::new(pool), Arc::new(cfg));
    // 定时刷新（自动扫描）：**只有 serve 会起这个线程**（一次性命令与测试里不起）。
    // 间隔为 0（默认）时它只是空转，每 5 秒看一眼设置；用户在设置页一开，下一拍就生效。
    crate::server::auto_scan::spawn(state.clone());
    let rt = match tokio::runtime::Runtime::new() {
        Ok(rt) => rt,
        Err(e) => {
            io.error(&format!("创建 tokio 运行时失败：{e}"));
            return Ok(1);
        }
    };
    match rt.block_on(server::run(state)) {
        Ok(()) => {
            crate::serverlog::info("server", "服务已停止");
            Ok(0)
        }
        Err(e) => {
            io.error(&format!("服务运行失败：{e}"));
            Ok(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("mr-jwt-{tag}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("建临时目录");
        dir
    }

    #[test]
    fn jwt_secret_is_generated_once_and_reused() {
        let dir = temp_dir("reuse");
        let mut cfg = Config::defaults();
        cfg.database.path = dir.join("music.db").to_string_lossy().into_owned();
        cfg.server.jwt_secret = String::new();

        let first = ensure_jwt_secret(&mut cfg).expect("应能生成");
        let path = first.expect("应该是新生成的文件");
        assert!(path.exists(), "密钥文件必须落盘");
        assert_eq!(cfg.server.jwt_secret.len(), 64, "32 字节 → 64 位 hex");
        assert!(
            cfg.server.jwt_secret.chars().all(|c| c.is_ascii_hexdigit()),
            "必须是 hex"
        );

        let written = std::fs::read_to_string(&path).expect("读回密钥");
        assert_eq!(
            written.trim(),
            cfg.server.jwt_secret,
            "磁盘上的内容必须和内存里的一致"
        );

        // 重启一次：复用同一个密钥（否则每次重启所有 token 都失效）
        let mut again = Config::defaults();
        again.database.path = cfg.database.path.clone();
        again.server.jwt_secret = String::new();
        ensure_jwt_secret(&mut again).expect("应能复用");
        assert_eq!(again.server.jwt_secret, cfg.server.jwt_secret);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn explicit_secret_wins_and_touches_nothing() {
        let dir = temp_dir("explicit");
        let mut cfg = Config::defaults();
        cfg.database.path = dir.join("music.db").to_string_lossy().into_owned();
        cfg.server.jwt_secret = "already-set".to_string();

        let got = ensure_jwt_secret(&mut cfg).expect("显式设置时不该报错");
        assert!(got.is_none(), "显式密钥不该生成文件");
        assert_eq!(cfg.server.jwt_secret, "already-set");
        assert!(
            !dir.join("jwt.secret").exists(),
            "显式密钥不该顺带写盘"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn random_secrets_differ() {
        let a = random_secret();
        let b = random_secret();
        assert_eq!(a.len(), 64);
        assert_ne!(a, b, "两次生成必须不同");
    }
}
