//! 插件管理面（2026-11-17）：上传 / 删除 / 试跑。
//!
//! 与 [`super::plugins`] 的分工：那边管「已装好的插件怎么用」（清单、开关、热重载），
//! 这里管「怎么把插件装进来」以及「装进来之前先验一下它到底能不能用」。
//!
//! ## 为什么只认单文件
//!
//! 插件协议就是「起一个子进程、按行读写 JSON」，一个文件足够表达；目录树会带来
//! 递归扫描、把资源包当插件、路径穿越这一串问题，收益却接近于零。
//!
//! ## 安全边界（全部由本模块把关）
//!
//! * 文件名：只允许字母 / 数字 / `-` / `_`，扩展名必须是 js / py / sh，禁止路径分隔符；
//! * 内容：上限 [`MAX_PLUGIN_BYTES`]，清单必须能解析且 `protocol` 必须是 1；
//! * 目标：只写插件目录这一层，先写临时文件再原子 rename；
//! * 权限：调用方必须是 admin（路由层用 `AdminUser` 提取器保证）。
//!
//! 插件是**任意代码**：沙箱限得住资源，限不住它读写磁盘。所以上传 / 删除都要记审计日志，
//! 界面上也要写清楚这一点。

use std::fmt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::db::repos::server_settings;
use crate::plugin::manifest::{parse_manifest, parse_manifest_str, PluginKind, PluginMeta};
use crate::plugin::pool::{PoolConfig, WorkerPool};
use crate::plugin::registry::{PROVIDER_DIR, SCRAPER_DIR};
use crate::plugin::protocol::{
    PluginRequest, PluginResponse, RequestOptions, ScrapeRequest, SongRef, TagValue,
    PROTOCOL_VERSION,
};
use crate::server::plugins::DISABLED_PREFIX;
use crate::server::state::AppState;

/// 单文件插件的大小上限。插件是脚本，2 MiB 已经宽松。
pub const MAX_PLUGIN_BYTES: usize = 2 * 1024 * 1024;
/// 允许的扩展名。
///
/// 只剩 `.js`：插件跑在 Node.js 运行时上（飞牛侧由 manifest 的
/// `install_dep_apps = nodejs_v24` + `cmd/main` 的 PATH 注入保证），
/// `.py` / `.sh` 没有可信的运行时来源，暂时不收。
const ALLOWED_EXTS: [&str; 1] = ["js"];
/// 探测一次插件最多等多久（插件自己的 timeout_ms 通常更短）。
const PROBE_ACQUIRE_WAIT: Duration = Duration::from_secs(5);
/// 试跑时希望插件回填的字段（与批量路径同一份口径）。
const WANT_FIELDS: [&str; 6] = ["title", "artist", "album", "year", "genre", "track"];

/// 上传 / 删除 / 试跑可能出的错。
#[derive(Debug)]
pub enum PluginEditError {
    /// 请求本身有问题（文件名、清单、协议版本…）—— 400
    BadRequest(String),
    /// 同名插件已存在且没勾「替换」—— 409
    Exists { file: String },
    /// 要删 / 要测的插件不在目录里 —— 404
    NotFound { file: String },
    /// 磁盘或数据库失败 —— 500
    Io(String),
}

impl fmt::Display for PluginEditError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PluginEditError::BadRequest(m) => write!(f, "{m}"),
            PluginEditError::Exists { file } => write!(f, "已存在同名插件 {file}，勾选「替换」后再试"),
            PluginEditError::NotFound { file } => write!(f, "插件目录里没有这个文件：{file}"),
            PluginEditError::Io(m) => write!(f, "插件文件操作失败：{m}"),
        }
    }
}

/// 校验通过、还没落盘的结果（界面上的「预览卡片」）。
#[derive(Debug, Clone)]
pub struct PluginPreview {
    /// 最终文件名（前缀 + 清单里的 name + 扩展名）—— 插件身份
    pub file: String,
    /// 相对插件目录的落点（`scraper/netease.js`）：装进哪个子目录由 kind 决定；
    /// 目录里已有同名文件时是它现在的位置（老布局可能就在根目录）。
    pub dest: String,
    pub name: String,
    /// scraper / provider / mv_provider
    pub kind: String,
    pub protocol: u32,
    pub capabilities: Vec<String>,
    pub timeout_ms: u64,
    pub max_concurrency: u32,
    pub bytes: usize,
    /// 目录里已有同名文件（界面要把安装按钮改成「替换」）
    pub exists: bool,
}

/// 试跑结果。
#[derive(Debug, Clone)]
pub struct ProbeOutcome {
    pub file: String,
    pub ok: bool,
    pub ms: u64,
    /// 插件给的候选（confidence 降序，最多 5 条）
    pub candidates: Vec<ProbeCandidate>,
    /// ok = false 时的中文原因
    pub error: Option<String>,
}

/// 试跑的一条候选（只保留人眼看的那几个字段）。
#[derive(Debug, Clone)]
pub struct ProbeCandidate {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub confidence: f64,
    pub source: Option<String>,
}

/// 校验一段插件文本（**不落盘**）。
pub fn preview_upload(
    dir: &Path,
    file_hint: Option<&str>,
    prefix: Option<&str>,
    content: &str,
) -> Result<PluginPreview, PluginEditError> {
    if content.trim().is_empty() {
        return Err(PluginEditError::BadRequest("文件是空的".to_string()));
    }
    if content.len() > MAX_PLUGIN_BYTES {
        return Err(PluginEditError::BadRequest(format!(
            "插件不能超过 {} KiB（这份 {} KiB）",
            MAX_PLUGIN_BYTES / 1024,
            content.len() / 1024
        )));
    }

    let hinted = match file_hint {
        Some(h) => Some(check_ext_only(h)?),
        None => None,
    };

    // 清单解析用的是「前 32 行」那份实现，不落盘也能跑。
    let meta = parse_manifest_str(content, Path::new("upload"))
        .map_err(|e| PluginEditError::BadRequest(format!("插件清单解析失败：{e}")))?;
    if meta.protocol != PROTOCOL_VERSION {
        return Err(PluginEditError::BadRequest(format!(
            "插件声明的是协议 {}，服务端只支持协议 {PROTOCOL_VERSION}",
            meta.protocol
        )));
    }

    let ext = hinted.unwrap_or_else(|| guess_ext(content).to_string());
    let raw = format!("{}{}", prefix.unwrap_or(""), meta.name);
    let id = sanitize_base(&raw)?;
    if id.len() > 64 {
        return Err(PluginEditError::BadRequest("插件名太长（超过 64 个字符）".to_string()));
    }
    // 已有同名插件就沿用它在哪（单文件或目录形式），替换时不会多出一份。
    let existing = find_plugin(dir, &id);
    let exists = existing.is_some();
    // 新装的是**单文件插件**：`<kind>/<id>.<ext>`。
    // 只有目录形式的插件（带 bin/ 那种）才会把入口叫 plugin.<ext>。
    let flat_name = format!("{id}.{ext}");
    let dest = match existing.as_ref().and_then(|p| p.strip_prefix(dir).ok()) {
        Some(rel) => rel.to_string_lossy().into_owned(),
        None => format!("{}/{}", kind_dir(meta.kind.as_str()), flat_name),
    };
    // 身份：单文件插件 = 文件名；目录插件 = 目录名（与 registry 的判定一致）。
    let identity = match existing.as_ref() {
        Some(p) => {
            let parent_is_id = p
                .parent()
                .and_then(|q| q.file_name())
                .map(|n| n.to_string_lossy() == id)
                .unwrap_or(false);
            if parent_is_id {
                id.clone()
            } else {
                p.file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| flat_name.clone())
            }
        }
        None => flat_name,
    };

    Ok(PluginPreview {
        file: identity,
        dest,
        name: meta.name.clone(),
        kind: meta.kind.as_str().to_string(),
        protocol: meta.protocol,
        capabilities: meta.capabilities.clone(),
        timeout_ms: meta.timeout_ms,
        max_concurrency: meta.max_concurrency,
        bytes: content.len(),
        exists,
    })
}

/// 真正落盘 + 热重载。`overwrite = false` 时同名直接 409。
pub fn install_upload(
    state: &AppState,
    content: &str,
    file_hint: Option<&str>,
    prefix: Option<&str>,
    overwrite: bool,
) -> Result<PluginPreview, PluginEditError> {
    let dir = PathBuf::from(&state.config.plugins.dir);
    let preview = preview_upload(&dir, file_hint, prefix, content)?;
    // 已有同名插件就**替换它自己那份入口脚本**（目录里的 bin/ 等其他文件原样保留）。
    if preview.exists && !overwrite {
        return Err(PluginEditError::Exists {
            file: preview.file.clone(),
        });
    }
    let dest = find_plugin(&dir, &preview.file).unwrap_or_else(|| dir.join(&preview.dest));
    let parent = dest.parent().map(Path::to_path_buf).unwrap_or_else(|| dir.clone());
    std::fs::create_dir_all(&parent).map_err(|e| PluginEditError::Io(e.to_string()))?;
    let tmp = parent.join(format!(".upload-{}-{}.tmp", std::process::id(), nanos()));
    std::fs::write(&tmp, content).map_err(|e| PluginEditError::Io(e.to_string()))?;
    if let Err(e) = std::fs::rename(&tmp, &dest) {
        let _ = std::fs::remove_file(&tmp);
        return Err(PluginEditError::Io(e.to_string()));
    }

    crate::serverlog::info(
        "plugin",
        format!(
            "安装插件 {}（{} 字节 · {} · sha256 略）",
            preview.file,
            content.len(),
            if overwrite { "替换" } else { "新增" }
        ),
    );

    super::plugins::reload(state).map_err(|e| PluginEditError::Io(e.to_string()))?;
    Ok(preview)
}

/// 删除插件文件 + 清掉它的开关记录 + 热重载。
pub fn delete_plugin(state: &AppState, file: &str) -> Result<(), PluginEditError> {
    let name = check_existing_name(file)?;
    let dir = PathBuf::from(&state.config.plugins.dir);
    let entry = find_plugin(&dir, &name).ok_or_else(|| PluginEditError::NotFound { file: name.clone() })?;

    // 两种形态：新布局是 `<kind>/<id>/` 一个目录（连 bin/ 一起删），
    // 老布局是直接一个文件。只删 plugins 目录里面的东西，不跟着符号链接跑。
    let is_dir_form = entry
        .parent()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy() == name)
        .unwrap_or(false);
    if is_dir_form {
        let plugin_dir = entry.parent().map(Path::to_path_buf).unwrap_or_else(|| entry.clone());
        std::fs::remove_dir_all(&plugin_dir).map_err(|e| PluginEditError::Io(e.to_string()))?;
    } else {
        let meta = std::fs::symlink_metadata(&entry)
            .map_err(|_| PluginEditError::NotFound { file: name.clone() })?;
        if !meta.file_type().is_file() {
            return Err(PluginEditError::BadRequest(
                "只能删除插件目录里的普通文件或插件目录".to_string(),
            ));
        }
        std::fs::remove_file(&entry).map_err(|e| PluginEditError::Io(e.to_string()))?;
    }

    // 开关是按插件身份存的：插件没了，这条记录就是垃圾。
    if let Ok(conn) = state.db.acquire() {
        let _ = server_settings::delete(&conn, &format!("{DISABLED_PREFIX}{name}"));
    }
    crate::serverlog::info("plugin", format!("删除插件 {name}"));

    super::plugins::reload(state).map_err(|e| PluginEditError::Io(e.to_string()))?;
    Ok(())
}

// ─────────────────────────────────────────────────────────────────────────────
// 目录形式插件的上传（2026-11-20）：浏览器「选择文件夹」→ 逐个文件写草稿 → 确认后整体搬运
// ─────────────────────────────────────────────────────────────────────────────

/// 草稿区（<plugins>/.drafts/<id>/）：扫描器只扫 kind 子目录，这里不会被当成插件。
pub const DRAFT_DIR: &str = ".drafts";
/// 一次目录上传的总大小上限。
const MAX_DRAFT_TOTAL: u64 = 128 * 1024 * 1024;
/// 单个文件上限（yt-dlp 的二进制约 34 MB，留出余量）。
const MAX_DRAFT_FILE: u64 = 64 * 1024 * 1024;

/// 清掉所有草稿（serve 启动时调用：上次没传完的半截目录不该一直躺着）。
pub fn purge_drafts(dir: &Path) {
    let drafts = dir.join(DRAFT_DIR);
    let Ok(entries) = std::fs::read_dir(&drafts) else {
        return;
    };
    for entry in entries.flatten() {
        let _ = std::fs::remove_dir_all(entry.path());
    }
}

/// 清掉超过 30 分钟没动过的草稿（刷新页面会丢掉前端手上的 id，靠这个兜底）。
fn purge_stale_drafts(dir: &Path) {
    let drafts = dir.join(DRAFT_DIR);
    let Ok(entries) = std::fs::read_dir(&drafts) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let stale = entry
            .metadata()
            .and_then(|m| m.modified())
            .map(|t| now.duration_since(t).map(|d| d.as_secs() > 30 * 60).unwrap_or(false))
            .unwrap_or(false);
        if stale {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// 建一个草稿目录，返回它的 id。
pub fn create_draft(dir: &Path) -> Result<String, PluginEditError> {
    purge_stale_drafts(dir);
    let id = format!("{}-{}", nanos(), std::process::id());
    let path = dir.join(DRAFT_DIR).join(&id);
    std::fs::create_dir_all(&path).map_err(|e| PluginEditError::Io(e.to_string()))?;
    Ok(id)
}

/// 草稿 id → 目录；id 只允许数字/字母/短横线（它来自服务端，仍然要挡一手）。
fn draft_dir(dir: &Path, id: &str) -> Result<PathBuf, PluginEditError> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !ok {
        return Err(PluginEditError::BadRequest("上传会话 id 不合法".to_string()));
    }
    let path = dir.join(DRAFT_DIR).join(id);
    if !path.is_dir() {
        return Err(PluginEditError::NotFound {
            file: id.to_string(),
        });
    }
    Ok(path)
}

/// 相对路径 → 安全的相对 PathBuf：禁绝对路径、禁 ..、禁反斜杠与盘符。
fn safe_rel(rel: &str) -> Result<PathBuf, PluginEditError> {
    let bad = || {
        PluginEditError::BadRequest(
            "文件路径不合法（不允许绝对路径或 ..）".to_string(),
        )
    };
    if rel.is_empty() || rel.len() > 300 || rel.contains('\\') || rel.starts_with('/') {
        return Err(bad());
    }
    let mut out = PathBuf::new();
    for seg in rel.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.contains(':') {
            return Err(bad());
        }
        out.push(seg);
    }
    Ok(out)
}

/// 目录总大小（草稿通常只有几十个文件，直接递归算）。
fn dir_size(path: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0;
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_file() {
            total += entry.metadata().map(|m| m.len()).unwrap_or(0);
        } else if ft.is_dir() {
            total += dir_size(&entry.path());
        }
    }
    total
}

/// 上传带不了可执行位，所以按**文件头**判断「这是不是个可执行文件」，落盘后补 0755。
///
/// 刻意不看路径：插件作者把二进制放哪都行（bin/、vendor/、甚至插件根目录），
/// 目录结构不该由我们规定；看 magic 才是真的。
///
/// 覆盖：ELF、Mach-O（含 universal/fat）、PE(MZ)、以 #! 开头的脚本；
/// 判断不出来的一律按普通文件处理（0644）。
fn looks_executable(bytes: &[u8]) -> bool {
    if bytes.starts_with(b"#!") {
        return true;
    }
    if bytes.starts_with(b"\x7fELF") {
        return true;
    }
    // Mach-O 32/64 位、大小端各一份；CAFEBABE / BEBAFECA 是 universal(fat)
    const MACHO: [&[u8]; 6] = [
        &[0xfe, 0xed, 0xfa, 0xce],
        &[0xce, 0xfa, 0xed, 0xfe],
        &[0xfe, 0xed, 0xfa, 0xcf],
        &[0xcf, 0xfa, 0xed, 0xfe],
        &[0xca, 0xfe, 0xba, 0xbe],
        &[0xbe, 0xba, 0xfe, 0xca],
    ];
    if MACHO.iter().any(|magic| bytes.starts_with(magic)) {
        return true;
    }
    // PE（Windows）
    bytes.starts_with(b"MZ")
}

/// 写一个草稿文件（原始字节），返回写完之后草稿的总大小。
pub fn save_draft_file(
    dir: &Path,
    id: &str,
    rel: &str,
    bytes: &[u8],
) -> Result<u64, PluginEditError> {
    if bytes.len() as u64 > MAX_DRAFT_FILE {
        return Err(PluginEditError::BadRequest(format!(
            "单个文件不能超过 {} MiB",
            MAX_DRAFT_FILE / 1024 / 1024
        )));
    }
    let base = draft_dir(dir, id)?;
    let rel_path = safe_rel(rel)?;
    let total = dir_size(&base);
    if total + bytes.len() as u64 > MAX_DRAFT_TOTAL {
        return Err(PluginEditError::BadRequest(format!(
            "整个插件目录不能超过 {} MiB",
            MAX_DRAFT_TOTAL / 1024 / 1024
        )));
    }
    let target = base.join(&rel_path);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| PluginEditError::Io(e.to_string()))?;
    }
    std::fs::write(&target, bytes).map_err(|e| PluginEditError::Io(e.to_string()))?;
    #[cfg(unix)]
    if looks_executable(bytes) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755));
    }
    Ok(total + bytes.len() as u64)
}


/// 看草稿里装的是什么（入口脚本由清单自动识别），返回与单文件上传同样的预览结构。
pub fn preview_draft(dir: &Path, id: &str) -> Result<PluginPreview, PluginEditError> {
    let base = draft_dir(dir, id)?;
    let entry = crate::plugin::registry::PluginRegistry::find_entry(&base).ok_or_else(|| {
        PluginEditError::BadRequest(
            "目录里没有带清单的入口脚本 plugin.js".to_string(),
        )
    })?;
    let meta = parse_manifest(&entry)
        .map_err(|e| PluginEditError::BadRequest(format!("插件清单解析失败：{e}")))?;
    if meta.protocol != PROTOCOL_VERSION {
        return Err(PluginEditError::BadRequest(format!(
            "插件声明的是协议 {}，服务端只支持协议 {PROTOCOL_VERSION}",
            meta.protocol
        )));
    }
    let plugin_id = sanitize_base(&meta.name)?;
    let entry_rel = entry
        .strip_prefix(&base)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| "plugin.js".to_string());
    Ok(PluginPreview {
        file: plugin_id.clone(),
        dest: format!(
            "{}/{}/{}",
            kind_dir(meta.kind.as_str()),
            plugin_id,
            entry_rel
        ),
        name: meta.name.clone(),
        kind: meta.kind.as_str().to_string(),
        protocol: meta.protocol,
        capabilities: meta.capabilities.clone(),
        timeout_ms: meta.timeout_ms,
        max_concurrency: meta.max_concurrency,
        bytes: dir_size(&base) as usize,
        exists: find_plugin(dir, &plugin_id).is_some(),
    })
}

/// 把草稿整体装成 <kind>/<id>/（替换时先删旧的，目录或单文件都算）。
pub fn install_draft(
    state: &AppState,
    id: &str,
    overwrite: bool,
) -> Result<PluginPreview, PluginEditError> {
    let dir = PathBuf::from(&state.config.plugins.dir);
    let preview = preview_draft(&dir, id)?;
    if preview.exists && !overwrite {
        return Err(PluginEditError::Exists {
            file: preview.file.clone(),
        });
    }
    let base = draft_dir(&dir, id)?;
    let target = dir
        .join(kind_dir(&preview.kind))
        .join(&preview.file);
    if let Some(existing) = find_plugin(&dir, &preview.file) {
        let parent_is_id = existing
            .parent()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy() == preview.file)
            .unwrap_or(false);
        if parent_is_id {
            if let Some(p) = existing.parent() {
                std::fs::remove_dir_all(p).map_err(|e| PluginEditError::Io(e.to_string()))?;
            }
        } else {
            std::fs::remove_file(&existing).map_err(|e| PluginEditError::Io(e.to_string()))?;
        }
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| PluginEditError::Io(e.to_string()))?;
    }
    // 同一块盘上直接 rename：要么整个目录出现，要么什么都不发生。
    std::fs::rename(&base, &target).map_err(|e| PluginEditError::Io(e.to_string()))?;
    crate::serverlog::info(
        "plugin",
        format!(
            "安装目录插件 {}（{} 字节 · {}）",
            preview.file,
            preview.bytes,
            if overwrite { "替换" } else { "新增" }
        ),
    );
    super::plugins::reload(state).map_err(|e| PluginEditError::Io(e.to_string()))?;
    Ok(preview)
}

/// 丢掉一个草稿（取消上传 / 安装成功后清场）。
pub fn discard_draft(dir: &Path, id: &str) {
    if let Ok(path) = draft_dir(dir, id) {
        let _ = std::fs::remove_dir_all(path);
    }
}

/// 子目录名 —— **目录名 = 清单里的 kind**。
fn kind_dir(kind: &str) -> &'static str {
    if kind == "provider" {
        PROVIDER_DIR
    } else {
        SCRAPER_DIR
    }
}

/// 找到这个插件现在的入口脚本（新布局找 `<kind>/<id>/` 里的入口，老布局找平铺文件）。
///
/// `id` 是插件身份：新布局是目录名，老布局是文件名本身（含扩展名）。
fn find_plugin(dir: &Path, id: &str) -> Option<PathBuf> {
    for kind in [SCRAPER_DIR, PROVIDER_DIR] {
        let plugin_dir = dir.join(kind).join(id);
        if plugin_dir.is_dir() {
            if let Some(entry) = crate::plugin::registry::PluginRegistry::find_entry(&plugin_dir) {
                return Some(entry);
            }
        }
        // 老布局：id 本身就是文件名（含扩展名），也可能是被去掉扩展名的 stem
        let raw = dir.join(kind).join(id);
        if raw.is_file() {
            return Some(raw);
        }
        for ext in ALLOWED_EXTS {
            let flat = dir.join(kind).join(format!("{id}.{ext}"));
            if flat.is_file() {
                return Some(flat);
            }
        }
    }
    let raw_root = dir.join(id);
    if raw_root.is_file() {
        return Some(raw_root);
    }
    for ext in ALLOWED_EXTS {
        let flat = dir.join(format!("{id}.{ext}"));
        if flat.is_file() {
            return Some(flat);
        }
    }
    None
}

/// 目录本身可能是配置里的相对路径（./tmp/plugins），插件进程的工作目录在别处，
/// spawn 之前必须折成绝对路径。
fn absolute(path: PathBuf) -> PathBuf {
    if path.is_absolute() {
        return path;
    }
    match std::env::current_dir() {
        Ok(cwd) => cwd.join(path),
        Err(_) => path,
    }
}

/// 拿一个真实的刮削请求去打一次插件 —— 只跑这一次，不写库、不动曲库。
pub fn probe_scraper(
    state: &AppState,
    file: &str,
    title: &str,
    artist: Option<&str>,
    album: Option<&str>,
) -> Result<ProbeOutcome, PluginEditError> {
    let name = check_existing_name(file)?;
    if title.trim().is_empty() {
        return Err(PluginEditError::BadRequest("歌名不能为空".to_string()));
    }
    // 插件目录可能是配置里的相对路径（./tmp/plugins），而插件进程的工作目录是别处，
    // 拿相对路径去 spawn 会变成「node ./tmp/plugins/x.js」→ 在 work_dir 里找不到文件。
    // 统一折成绝对路径（registry 那边对目录做了同样的事）。
    let path = find_plugin(&PathBuf::from(&state.config.plugins.dir), &name)
        .map(absolute)
        .ok_or_else(|| PluginEditError::NotFound { file: name.clone() })?;
    let meta = parse_manifest(&path)
        .map_err(|e| PluginEditError::BadRequest(format!("插件清单解析失败：{e}")))?;
    if meta.kind != PluginKind::Scraper {
        return Err(PluginEditError::BadRequest(
            "试跑目前只支持刮削插件（下载源插件的试下载稍后再说）".to_string(),
        ));
    }

    probe_with_meta(state, &meta, &name, title, artist, album)
}

fn probe_with_meta(
    state: &AppState,
    meta: &PluginMeta,
    file: &str,
    title: &str,
    artist: Option<&str>,
    album: Option<&str>,
) -> Result<ProbeOutcome, PluginEditError> {
    let work_root = std::env::temp_dir().join(super::state::PLUGIN_WORK_ROOT);
    let pool = WorkerPool::new(
        meta.clone(),
        state.config.plugins.sandbox_config(),
        work_root,
        PoolConfig::for_meta(meta),
    );

    let started = Instant::now();
    let outcome = {
        let mut guard = match pool.acquire(PROBE_ACQUIRE_WAIT) {
            Ok(g) => g,
            Err(e) => {
                pool.shutdown();
                return Ok(ProbeOutcome {
                    file: file.to_string(),
                    ok: false,
                    ms: started.elapsed().as_millis() as u64,
                    candidates: Vec::new(),
                    error: Some(format!("借不到插件进程：{e}")),
                });
            }
        };
        let request = PluginRequest::Scrape(ScrapeRequest {
            id: format!("probe-{}", nanos()),
            song: SongRef {
                title: Some(title.trim().to_string()),
                artist: artist.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                album: album.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
                ..SongRef::default()
            },
            work_dir: guard.work_dir().to_string_lossy().into_owned(),
            want: WANT_FIELDS.iter().map(|w| (*w).to_string()).collect(),
            options: RequestOptions {
                timeout_ms: Some(meta.timeout_ms),
                exclude_urls: Vec::new(),
            },
        });
        guard.call(&request).map(|resp| (resp, guard.work_dir().to_path_buf()))
    };
    pool.shutdown();

    let ms = started.elapsed().as_millis() as u64;
    match outcome {
        Err(e) => Ok(ProbeOutcome {
            file: file.to_string(),
            ok: false,
            ms,
            candidates: Vec::new(),
            error: Some(format!("调用插件失败：{e}")),
        }),
        Ok((PluginResponse::ScrapeOk(ok), _)) => {
            let candidates: Vec<ProbeCandidate> = ok
                .ranked()
                .iter()
                .take(5)
                .map(|c| ProbeCandidate {
                    title: tag_text(&c.tags.title),
                    artist: tag_text(&c.tags.artist),
                    album: tag_text(&c.tags.album),
                    confidence: c.confidence,
                    source: c.source.clone(),
                })
                .collect();
            Ok(ProbeOutcome {
                file: file.to_string(),
                ok: true,
                ms,
                candidates,
                error: None,
            })
        }
        Ok((PluginResponse::Error(err), _)) => Ok(ProbeOutcome {
            file: file.to_string(),
            ok: false,
            ms,
            candidates: Vec::new(),
            error: Some(format!("插件回了错误：{}", err.error.message)),
        }),
        Ok((other, _)) => Ok(ProbeOutcome {
            file: file.to_string(),
            ok: false,
            ms,
            candidates: Vec::new(),
            error: Some(format!("响应的 action 不对（收到 {:?}）", other.action())),
        }),
    }
}

fn tag_text(v: &TagValue) -> Option<String> {
    match v {
        TagValue::Text(t) => Some(t.clone()),
        TagValue::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn nanos() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

/// 文件名里只留「字母 / 数字 / - / _」，其余一律报错（不做静默替换，否则用户以为名字对上了）。
fn sanitize_base(raw: &str) -> Result<String, PluginEditError> {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
            out.push(c.to_ascii_lowercase());
        } else if c == '.' || c == ' ' {
            // 点号与空格出现在清单 name 里很常见（"yt-dlp" 没事，"my.plugin" 就有）
            out.push('-');
        } else {
            return Err(PluginEditError::BadRequest(format!(
                "插件名里有不允许的字符「{c}」（只允许字母 / 数字 / - / _）"
            )));
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        return Err(PluginEditError::BadRequest(
            "插件名为空：清单里的 name 必须是可用的文件名".to_string(),
        ));
    }
    if trimmed.len() > 60 {
        return Err(PluginEditError::BadRequest(
            "插件名太长（超过 60 个字符）".to_string(),
        ));
    }
    Ok(trimmed)
}

/// 用户显式给了文件名：只取扩展名（基名一律由清单的 name 决定）。
fn check_ext_only(name: &str) -> Result<String, PluginEditError> {
    if name.contains('/') || name.contains('\\') {
        return Err(PluginEditError::BadRequest(
            "文件名不能包含路径分隔符".to_string(),
        ));
    }
    match name.rsplit_once('.') {
        Some((_, ext)) if ALLOWED_EXTS.contains(&ext.to_ascii_lowercase().as_str()) => {
            Ok(ext.to_ascii_lowercase())
        }
        _ => Err(PluginEditError::BadRequest(format!(
            "扩展名必须是 {} 之一",
            ALLOWED_EXTS.join(" / ")
        ))),
    }
}

/// 删除时校验：必须是单层、允许的扩展名，且不能是 `.` / `..`。
fn check_existing_name(name: &str) -> Result<String, PluginEditError> {
    // 插件身份现在是**目录名**（`netease`），老布局才是文件名（`netease.js`）。
    // 两者都放行：这里只挡路径穿越和怪字符。
    let bad = || {
        PluginEditError::BadRequest(
            "插件名不合法：只允许字母 / 数字 / - _ .，不能带路径分隔符".to_string(),
        )
    };
    if name.is_empty() || name.len() > 80 {
        return Err(bad());
    }
    if name.contains('/') || name.contains('\\') || name.contains("..") || name.starts_with('.') {
        return Err(bad());
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(bad());
    }
    Ok(name.to_string())
}

/// 没给文件名时按 shebang 猜扩展名（猜不出就当 .js，和仓库里的示例一致）。
fn guess_ext(content: &str) -> &'static str {
    let first = content.lines().next().unwrap_or("");
    if first.contains("python") {
        "py"
    } else if first.contains("bash") || first.contains("/sh") {
        "sh"
    } else {
        "js"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("mr-plugin-admin-{}-{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("建临时目录");
        path
    }

    /// 可执行位按**文件头**给，不看目录：放 bin/ 还是 vendor/ 都一样。
    #[cfg(unix)]
    #[test]
    fn draft_binaries_get_executable_bit_by_magic_not_path() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("draft-exec");
        let id = create_draft(&dir).expect("建草稿");
        let macho: &[u8] = &[0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00];
        // 故意放在 vendor/ 而不是 bin/：目录结构不该决定权限
        save_draft_file(&dir, &id, "vendor/tool", macho).expect("写二进制");
        save_draft_file(&dir, &id, "bin/notes.txt", b"just text").expect("写文本");
        save_draft_file(&dir, &id, "plugin.js", b"// entry").expect("写入口脚本");

        let root = dir.join(DRAFT_DIR).join(&id);
        let mode = |p: &Path| std::fs::metadata(p).expect("元数据").permissions().mode() & 0o777;

        assert_eq!(mode(&root.join("vendor").join("tool")), 0o755, "Mach-O 文件要可执行");
        assert_eq!(
            mode(&root.join("bin").join("notes.txt")),
            0o644,
            "bin/ 里的普通文本不该因为目录名被 chmod"
        );
        assert_eq!(mode(&root.join("plugin.js")) & 0o111, 0, "入口脚本不该被 chmod");

        // 直接问函数本身：路径参数已经去掉了，只剩字节
        assert!(looks_executable(b"\x7fELF...."));
        assert!(looks_executable(b"#!/bin/sh\n"));
        assert!(!looks_executable(b"hello"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
