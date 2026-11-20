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
use crate::plugin::protocol::{
    PluginRequest, PluginResponse, RequestOptions, ScrapeRequest, SongRef, TagValue,
    PROTOCOL_VERSION,
};
use crate::server::plugins::DISABLED_PREFIX;
use crate::server::state::AppState;

/// 单文件插件的大小上限。插件是脚本，2 MiB 已经宽松。
pub const MAX_PLUGIN_BYTES: usize = 2 * 1024 * 1024;
/// 允许的扩展名。
const ALLOWED_EXTS: [&str; 3] = ["js", "py", "sh"];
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
    /// 最终文件名（前缀 + 清单里的 name + 扩展名）
    pub file: String,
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
    let base = sanitize_base(&raw)?;
    let file = format!("{base}.{ext}");
    if file.len() > 80 {
        return Err(PluginEditError::BadRequest("文件名太长（超过 80 个字符）".to_string()));
    }
    let exists = dir.join(&file).is_file();

    Ok(PluginPreview {
        file,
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
    let dest = dir.join(&preview.file);
    if dest.is_file() && !overwrite {
        return Err(PluginEditError::Exists {
            file: preview.file.clone(),
        });
    }

    std::fs::create_dir_all(&dir).map_err(|e| PluginEditError::Io(e.to_string()))?;
    let tmp = dir.join(format!(".upload-{}-{}.tmp", std::process::id(), nanos()));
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
    let dest = dir.join(&name);

    let meta = std::fs::symlink_metadata(&dest)
        .map_err(|_| PluginEditError::NotFound { file: name.clone() })?;
    if !meta.file_type().is_file() {
        return Err(PluginEditError::BadRequest(
            "只能删除插件目录里的普通文件".to_string(),
        ));
    }
    std::fs::remove_file(&dest).map_err(|e| PluginEditError::Io(e.to_string()))?;

    // 开关是按文件名存的：文件没了，这条记录就是垃圾。
    if let Ok(conn) = state.db.acquire() {
        let _ = server_settings::delete(&conn, &format!("{DISABLED_PREFIX}{name}"));
    }
    crate::serverlog::info("plugin", format!("删除插件 {name}"));

    super::plugins::reload(state).map_err(|e| PluginEditError::Io(e.to_string()))?;
    Ok(())
}

/// 把「插件目录 + 文件名」拼成绝对路径（目录本身可能是相对 cwd 的）。
fn abs_join(dir: &str, file: &str) -> PathBuf {
    let base = PathBuf::from(dir);
    let base = if base.is_absolute() {
        base
    } else {
        match std::env::current_dir() {
            Ok(cwd) => cwd.join(base),
            Err(_) => base,
        }
    };
    base.join(file)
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
    let path = abs_join(&state.config.plugins.dir, &name);
    if !path.is_file() {
        return Err(PluginEditError::NotFound { file: name.clone() });
    }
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
    let bad = || PluginEditError::BadRequest("文件名不合法".to_string());
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err(bad());
    }
    if name.starts_with('.') {
        return Err(bad());
    }
    match name.rsplit_once('.') {
        Some((_, ext)) if ALLOWED_EXTS.contains(&ext.to_ascii_lowercase().as_str()) => {
            Ok(name.to_string())
        }
        _ => Err(PluginEditError::BadRequest(format!(
            "扩展名必须是 {} 之一",
            ALLOWED_EXTS.join(" / ")
        ))),
    }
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
