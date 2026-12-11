//! 插件注册表 —— 扫描插件目录、解析清单、组装**有序**的刮削插件表。
//!
//! 这是把 S9（清单解析）/ S10（协议）/ S11（worker 池）/ S12（沙箱）真正接起来的
//! 那一环：没有它，`ScrapeService` 只能拿到空插件表，刮削必然每一首都失败。
//!
//! ## 顺序有语义
//!
//! **用户靠文件名前缀控制尝试顺序**（如 `10-netease.js`、`20-qqmusic.js`）：
//! 画布的刮削是「顺序回退、命中即停」，所以本模块**按文件名升序**排序后再组装，
//! 绝不依赖 `read_dir` 的原始顺序（那个顺序由文件系统决定，不可复现）。
//!
//! ## 容错口径
//!
//! 单个插件坏掉**不能拖垮整体**：清单缺失 / JSON 非法 / 协议版本不认 / 类型不是
//! scraper / 工作目录建不出来，一律记进 [`LoadReport::skipped`]（带中文原因）后
//! 继续处理下一个文件。只有「整个目录读不了」才会在 report 里留下一条以目录为名的记录。
//!
//! ## 目录不存在不是错误
//!
//! 全新安装本来就没有插件。`dir` 不存在（或不是目录）时返回**空报告**，
//! 由调用方（`server::state`）决定怎么提示；这里不 panic、不报错。
//!
//! ## 只扫一层
//!
//! 插件就是目录下的一层普通文件：不递归子目录，隐藏文件（`.` 开头）与非普通文件
//! （目录 / 符号链接 / 设备……）直接忽略。符号链接一并忽略，避免顺着链接跑出插件目录。
//!
//! ## 路径会转成绝对路径
//!
//! worker 池 spawn 时会用 `current_dir(work_dir)` 把子进程切到工作目录，所以插件命令里
//! 的脚本路径**必须绝对**，否则 `node plugins/x.js` 会在 work_dir 下找不到文件。
//! 本模块在扫描前把 `dir` 转成绝对路径（相对路径按进程 cwd 解析），清单里的
//! `meta.path` 与据此推断的命令自然也是绝对路径。
//!
//! ## 与分层的一处偏离
//!
//! 返回值是 [`crate::service::ScrapePlugin`]，即 plugin 层引用了 service 层的类型，
//! 与画布「plugin → service 单向依赖」的约定相反。这样做的原因是 `ScrapePlugin`
//! （清单 + 沙箱 + 工作目录根）定义在 `service::scrape`，而本次改动不允许触碰
//! `src/service/`，无法把它下沉到 plugin 层；与其复制一个同形结构再由 state 转换，
//! 不如直接复用它，避免两处定义漂移。

use std::fs;
use std::path::{Path, PathBuf};

use crate::plugin::manifest::{parse_manifest, PluginKind};
use crate::service::ScrapePlugin;

use super::sandbox::SandboxConfig;

/// 一次插件目录扫描的结果：装了什么、跳过了什么及为什么。
///
/// `loaded` 的顺序**就是**刮削的尝试顺序（顺序回退、命中即停）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LoadReport {
    /// 成功加载的插件，元素是**文件名**（与 [`PluginRegistry::plugins`] 一一对应、同序）。
    pub loaded: Vec<String>,
    /// 被跳过的文件：`(文件名, 中文原因)`。目录整体读不了时第一项是目录路径。
    pub skipped: Vec<(String, String)>,
}

impl LoadReport {
    /// 一个插件都没加载到（全新安装 / 目录配错都会是这个状态）。
    pub fn is_empty(&self) -> bool {
        self.loaded.is_empty()
    }

    /// 加载到的插件数。
    pub fn loaded_count(&self) -> usize {
        self.loaded.len()
    }

    /// 跳过的文件数。
    pub fn skipped_count(&self) -> usize {
        self.skipped.len()
    }
}


/// 旧版本把「文件名」当插件身份（`netease.js`），新布局是目录名（`netease`）。
/// 查顺序时两种写法都认，免得升级后用户拖出来的顺序一夜回到默认值。
fn strip_ext(name: &str) -> &str {
    name.trim_end_matches(".js")
        .trim_end_matches(".py")
        .trim_end_matches(".sh")
}

/// 非 `.js` 的跳过原因。
///
/// 2026-12 起插件入口只收 `.js`：插件跑在 Node.js 运行时上（飞牛侧由
/// fpk manifest 的 `install_dep_apps = nodejs_v24` 保证），`.py` / `.sh`
/// 在 NAS 上没有可信的运行时来源，收进来只会变成「spawn 失败」这种谜语。
const ONLY_JS: &str = "插件现在只支持 .js（需要 Node.js 运行时）";

/// 扩展名是不是 js（大小写不敏感）。
fn is_js_file(path: &Path) -> bool {
    path.extension()
        .map(|e| e.eq_ignore_ascii_case("js"))
        .unwrap_or(false)
}

fn order_rank(order: &[String], id: &str) -> Option<usize> {
    order.iter().position(|f| f == id || strip_ext(f) == id)
}
/// 已加载的刮削插件表 + 本次加载报告。
///
/// 为什么不是 `load` 直接返回 [`LoadReport`]：调用方同时需要**有序的插件表**
/// （交给 `ScrapeService`）和**报告**（启动日志 / 管理端展示），两样都得拿到。
/// 各自用 [`PluginRegistry::plugins`] / [`PluginRegistry::report`] 取。
#[derive(Debug, Clone)]
pub struct PluginRegistry {
    /// kind = scraper（刮削 / 标签抓取）
    plugins: Vec<ScrapePlugin>,
    /// kind = provider（下载音源）。**与刮削是两条互不相干的线**，所以分开两张表。
    providers: Vec<ScrapePlugin>,
    /// 刮削插件的**文件名**，与 plugins 同序等长。
    ///
    /// 单独存一份而不是「从 report.loaded 里切前 n 个」：那套切法默认「刮削一定排在
    /// 下载源前面」，一旦某个 provider 的文件名排在前面（比如 a-provider.js），
    /// 两边就会互相串位 —— 2026-11-20 按类型分目录后这个假设更站不住了。
    scraper_file_names: Vec<String>,
    provider_file_names: Vec<String>,
    report: LoadReport,
}

/// 刮削尝试的默认优先级（命中即停，排在前面的先试）。
///
/// 不在表里的插件排在后面、按文件名升序 —— 所以新加插件默认垫底，不会悄悄插队。
const PREFERRED_ORDER: &[&str] = &["netease", "qq", "kugou", "itunes", "musicbrainz"];

/// 按类型分的两个子目录名 —— **与清单里的 `kind` 一一对应**。
///
/// 2026-11-20 起插件不再平铺在根目录：根目录只留给「老布局 / 用户随手丢进来的文件」，
/// 界面上传会按 kind 自动放进对应子目录。
pub const SCRAPER_DIR: &str = "scraper";
/// 下载源插件目录（kind = provider）。
pub const PROVIDER_DIR: &str = "provider";

impl PluginRegistry {
    /// `order` 是**用户拖出来的顺序**（存 `server_settings` 的 `plugin.order`，按文件名）；
    /// 空 = 还没人拖过，退回「偏好表 + 文件名」的默认顺序。
    ///
    /// 扫 `dir`、逐个解析清单、组装有序插件表，并为每个插件建好独立工作目录。
    ///
    /// `work_root` 是工作目录的**根**：每个插件用 `<work_root>/<文件名>/`，由本方法
    /// `create_dir_all` 建出来。这个目录是插件写封面等产物的地方，**必须可写**；
    /// 建不出来就把该插件记进 `skipped`（跑不了的插件不该假装加载成功）。
    ///
    /// 任何单个文件的问题都只进 `report.skipped`，不影响其它插件继续加载。
    /// 目录不存在 / 不是目录 → 空表 + 空报告（不是错误）。
    pub fn load(
        dir: &Path,
        sandbox: SandboxConfig,
        work_root: PathBuf,
        order: &[String],
    ) -> PluginRegistry {
        let mut report = LoadReport::default();
        let mut plugins: Vec<ScrapePlugin> = Vec::new();
        let mut providers: Vec<ScrapePlugin> = Vec::new();
        let mut scraper_file_names: Vec<String> = Vec::new();
        let mut provider_file_names: Vec<String> = Vec::new();

        // 目录不存在 / 不是目录：全新安装的常态，空报告返回，不报错。
        if !dir.is_dir() {
            return PluginRegistry {
                plugins,
                providers,
                scraper_file_names: Vec::new(),
                provider_file_names: Vec::new(),
                report,
            };
        }
        let base = absolute_path(dir);

        // 插件布局（2026-11-20 起）：**一个插件一个文件夹**
        //   plugins/scraper/<id>/plugin.js
        //   plugins/provider/<id>/plugin.js
        // 目录名 = 插件身份（开关 / 顺序 / 接口路径都用它）。
        // 根目录与 kind 目录下的**平铺单文件**是老布局，仍然认（serve 启动时迁移），
        // 那时身份就是文件名本身。
        let mut files: Vec<(String, PathBuf, Option<String>)> = Vec::new();
        for sub in [SCRAPER_DIR, PROVIDER_DIR] {
            let sub_dir = base.join(sub);
            if sub_dir.is_dir() {
                Self::collect_kind_dir(sub, &sub_dir, &mut files, &mut report);
            }
        }
        Self::collect_root_files(&base, &mut files, &mut report);

        // 尝试顺序，两级：
        //   1. 用户拖过（server_settings 里有 plugin.order）→ **完全按用户的**；
        //      没被记录的文件（新装进来的）排后面，按文件名。
        //   2. 没拖过 → 偏好表兜底：netease → qq → kugou → itunes → musicbrainz，
        //      表里没有的按文件名。
        //
        // 为什么第 2 级是这个顺序：以前是纯文件名升序（itunes → kugou → musicbrainz
        // → netease → qq），结果中文歌大量被 kugou 抢先命中，而它的封面覆盖率不如 qq
        //（2026-11 用户反馈）。
        //
        // 2026-11-20：顺序改成用户可以在界面上拖（用户要求），默认顺序只负责「没拖过」
        // 和「新插件」。
        if order.is_empty() {
            files.sort_by_key(|(name, _, _)| {
                // `name` 是**文件名**（`netease.js`），不是清单里的 `netease` ——
                // 先剥扩展名再比对，否则优先级表一个都匹配不上（踩过）。
                let stem = name
                    .trim_end_matches(".js")
                    .trim_end_matches(".py")
                    .trim_end_matches(".sh");
                let rank = PREFERRED_ORDER.iter().position(|p| *p == stem);
                (rank.unwrap_or(usize::MAX), name.clone())
            });
        } else {
            files.sort_by_key(|(name, _, _)| {
                let rank = order_rank(order, name).unwrap_or(usize::MAX);
                (rank, name.clone())
            });
        }

        // 插件身份是**文件名**（开关、顺序、接口路径都用它）：
        // 两个子目录里出现同名文件时，先排序靠前的那个生效，后来的明确记进 skipped。
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

        for (file, path, expected_kind) in files {
            if !seen.insert(file.clone()) {
                report.skipped.push((
                    file,
                    "和另一个子目录里的插件同名（插件按文件名区分，后者已忽略）".to_string(),
                ));
                continue;
            }

            let meta = match parse_manifest(&path) {
                Ok(meta) => meta,
                Err(e) => {
                    // 清单缺失 / JSON 非法 / 协议版本不认……原因原样透出（Display 已是中文）。
                    report.skipped.push((file, e.to_string()));
                    continue;
                }
            };

            // 目录名 = kind：放进 scraper/ 却写着 provider 的，宁可跳过也别"从别的栏冒出来"。
            if let Some(dir_kind) = expected_kind.as_deref() {
                if dir_kind != meta.kind.as_str() {
                    report.skipped.push((
                        file,
                        format!(
                            "放在 {dir_kind}/ 里，但清单写的是 {}（目录名要和 kind 一致）",
                            meta.kind.as_str()
                        ),
                    ));
                    continue;
                }
            }

            // 目前接两种：scraper（刮削）与 provider（下载音源）。mv_provider 还没接。
            let is_provider = meta.kind == PluginKind::Provider;
            if meta.kind != PluginKind::Scraper && !is_provider {
                report.skipped.push((
                    file,
                    format!(
                        "插件类型是 {}，目前只加载 scraper 与 provider（已跳过）",
                        meta.kind.as_str()
                    ),
                ));
                continue;
            }

            // 每个插件一个独立工作目录，且必须建得出来（建不出来这个插件就跑不了）。
            let plugin_work_root = work_root.join(&file);
            if let Err(e) = fs::create_dir_all(&plugin_work_root) {
                report.skipped.push((
                    file,
                    format!("创建工作目录 {} 失败：{e}", plugin_work_root.display()),
                ));
                continue;
            }

            report.loaded.push(file.clone());
            let entry = ScrapePlugin {
                meta,
                sandbox: sandbox.clone(),
                work_root: plugin_work_root,
            };
            if is_provider {
                provider_file_names.push(file);
                providers.push(entry);
            } else {
                scraper_file_names.push(file);
                plugins.push(entry);
            }
        }

        PluginRegistry {
            plugins,
            providers,
            scraper_file_names,
            provider_file_names,
            report,
        }
    }

    /// 收一个**kind 子目录**下的插件：子目录 = 一个插件（目录名是身份），
    /// 平铺文件 = 老布局（身份是文件名）。
    fn collect_kind_dir(
        kind: &str,
        dir: &Path,
        out: &mut Vec<(String, PathBuf, Option<String>)>,
        report: &mut LoadReport,
    ) {
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) => {
                report
                    .skipped
                    .push((dir.display().to_string(), format!("读取插件目录失败：{e}")));
                return;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(e) => {
                    report
                        .skipped
                        .push(("<目录项>".to_string(), format!("读取目录项失败：{e}")));
                    continue;
                }
            };
            let name = entry.file_name();
            let label = name.to_string_lossy().into_owned();
            if label.starts_with('.') {
                continue;
            }
            match entry.file_type() {
                Ok(ft) if ft.is_dir() => {
                    match Self::find_entry(&entry.path()) {
                        Some(entry_file) => out.push((label, entry_file, Some(kind.to_string()))),
                        None => report.skipped.push((
                            label,
                            "目录里没有带清单的入口脚本 plugin.js（非 .js 一律不收）".to_string(),
                        )),
                    }
                }
                // 老布局：直接平铺在 kind 目录下的单文件插件（权限等异常会走这里）
                Ok(ft) if ft.is_file() => {
                    if is_js_file(&entry.path()) {
                        out.push((label, entry.path(), Some(kind.to_string())));
                    } else {
                        report.skipped.push((label, ONLY_JS.to_string()));
                    }
                }
                Ok(_) => {}
                Err(e) => report.skipped.push((
                    label,
                    format!("读取文件类型失败：{e}"),
                )),
            }
        }
    }

    /// 根目录只认**平铺的老布局文件**；子目录（scraper/、provider/、examples/ 之类）
    /// 不在这里处理 —— 插件必须放进 kind 子目录。
    fn collect_root_files(
        dir: &Path,
        out: &mut Vec<(String, PathBuf, Option<String>)>,
        report: &mut LoadReport,
    ) {
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(e) => {
                report
                    .skipped
                    .push((dir.display().to_string(), format!("读取插件目录失败：{e}")));
                return;
            }
        };
        for entry in entries {
            let Ok(entry) = entry else { continue };
            let name = entry.file_name();
            let label = name.to_string_lossy().into_owned();
            if label.starts_with('.') {
                continue;
            }
            match entry.file_type() {
                Ok(ft) if ft.is_file() => {
                    if is_js_file(&entry.path()) {
                        out.push((label, entry.path(), None));
                    } else {
                        report.skipped.push((label, ONLY_JS.to_string()));
                    }
                }
                _ => {}
            }
        }
    }

    /// 在插件目录里找入口脚本：按文件名排序，第一个**清单能解析**的普通文件。
    pub(crate) fn find_entry(plugin_dir: &Path) -> Option<PathBuf> {
        let mut candidates: Vec<PathBuf> = fs::read_dir(plugin_dir)
            .ok()?
            .flatten()
            .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
            .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
            // 入口只认 .js：其他脚本没有可信的运行时来源（见 ONLY_JS）
            .filter(|e| is_js_file(&e.path()))
            .map(|e| e.path())
            .collect();
        candidates.sort();
        candidates
            .into_iter()
            .find(|path| parse_manifest(path).is_ok())
    }

    /// 按尝试顺序排列的插件表（交给 `ScrapeService::new`）。
    /// kind = provider 的插件表（下载音源）。空表 = 没装下载插件，调用方据此报错。
    pub fn providers(&self) -> &[ScrapePlugin] {
        &self.providers
    }

    pub fn plugins(&self) -> &[ScrapePlugin] {
        &self.plugins
    }

    /// provider 对应的**文件名**（与 [`Self::providers`] 同序等长）。
    ///
    /// 为什么需要：开关是按**文件名**存的（`plugin.disabled.yt-dlp.js`），而
    /// `ScrapePlugin.meta.name` 是清单里的短名（`yt-dlp`）。没有这份映射，
    /// provider 的开关就没法落地 —— 实测界面上根本看不到 yt-dlp，关掉也不生效。
    pub fn provider_files(&self) -> Vec<String> {
        self.provider_file_names.clone()
    }

    /// 刮削插件对应的文件名（与 [`Self::plugins`] 同序等长）。
    pub fn plugin_files(&self) -> Vec<String> {
        self.scraper_file_names.clone()
    }

    /// 取出插件表（消费 registry，省一次 clone）。
    pub fn into_plugins(self) -> Vec<ScrapePlugin> {
        self.plugins
    }

    /// 本次加载报告。
    pub fn report(&self) -> &LoadReport {
        &self.report
    }
}

/// 相对路径按进程 cwd 解析成绝对路径；已经是绝对路径就原样返回。
///
/// 拿不到 cwd（理论上不会）时退回原路径：扫描仍能进行，只是命令里的脚本路径可能不是绝对。
fn absolute_path(dir: &Path) -> PathBuf {
    if dir.is_absolute() {
        return dir.to_path_buf();
    }
    match std::env::current_dir() {
        Ok(cwd) => cwd.join(dir),
        Err(_) => dir.to_path_buf(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    /// 进程内唯一的临时目录，析构即删。
    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> TempDir {
            static SEQ: AtomicU64 = AtomicU64::new(0);
            let seq = SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "mr-plugin-registry-{}-{tag}-{seq}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).expect("建测试临时目录");
            TempDir { path }
        }

        fn path(&self) -> &Path {
            &self.path
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    /// 造一个工作根（registry 只负责在其下建每个插件的工作目录）。
    fn work_root(dir: &TempDir) -> PathBuf {
        dir.path().join("work")
    }

    /// 写一个带清单的文件（json 原样嵌进注释块）。
    fn write_manifest(dir: &Path, file: &str, json: &str) {
        let text = format!("// @music-robot
// {json}
// @end
");
        fs::write(dir.join(file), text).expect("写插件文件");
    }

    /// 写一个合法的 scraper 插件。
    fn write_scraper(dir: &Path, file: &str, name: &str) {
        write_manifest(
            dir,
            file,
            &format!(r#"{{"name":"{name}","kind":"scraper","protocol":1}}"#),
        );
    }

    fn load(dir: &Path, work: &Path) -> PluginRegistry {
        PluginRegistry::load(dir, SandboxConfig::default(), work.to_path_buf(), &[])
    }

    /// 从报告里取出某个文件被跳过的原因。
    fn reason_of(report: &LoadReport, file: &str) -> String {
        report
            .skipped
            .iter()
            .find(|(name, _)| name == file)
            .map(|(_, reason)| reason.clone())
            .unwrap_or_else(|| panic!("{file} 应当出现在 skipped 里：{report:?}"))
    }

    fn assert_chinese(text: &str) {
        assert!(
            text.chars().any(|c| ('一'..='鿿').contains(&c)),
            "原因必须是中文：{text}"
        );
    }

    /// 验证：多个插件全部加载，且顺序按**文件名升序**（b.js 在 a.js 之后）。
    #[test]
    fn loads_scrapers_sorted_by_file_name() {
        let tmp = TempDir::new("order");
        let dir = tmp.path().join("plugins");
        fs::create_dir_all(&dir).expect("建插件目录");
        // 故意乱序创建，且文件名顺序与插件 name 顺序不同：断言的是**文件名**顺序。
        write_scraper(&dir, "b.js", "bbb");
        write_scraper(&dir, "a.js", "aaa");
        write_scraper(&dir, "c.js", "ccc");

        let reg = load(&dir, &work_root(&tmp));
        assert_eq!(
            reg.report().loaded,
            vec!["a.js", "b.js", "c.js"],
            "必须按文件名升序，不能依赖 read_dir 顺序"
        );
        assert!(reg.report().skipped.is_empty(), "没有坏文件不该有 skipped");
        let names: Vec<&str> = reg.plugins().iter().map(|p| p.meta.name.as_str()).collect();
        assert_eq!(names, vec!["aaa", "bbb", "ccc"], "插件表顺序与报告一致");
        assert!(!reg.report().is_empty());
        assert_eq!(reg.report().loaded_count(), 3);
        assert_eq!(reg.report().skipped_count(), 0);
    }

    /// 非 `.js` 一律跳过，并给出能看懂的原因。
    ///
    /// 2026-12 的决策：插件只跑在 Node.js 运行时上（.py / .sh 没有可信来源），
    /// 静默忽略会让用户以为「传上去了只是没生效」。
    #[test]
    fn non_js_plugins_are_skipped_with_a_reason() {
        let tmp = TempDir::new("only-js");
        let dir = tmp.path().join("plugins");
        fs::create_dir_all(&dir).expect("建插件目录");
        write_scraper(&dir, "ok.js", "ok");
        write_scraper(&dir, "old.py", "old");

        let reg = load(&dir, &work_root(&tmp));
        assert_eq!(reg.report().loaded, vec!["ok.js"]);
        assert_eq!(reg.report().skipped.len(), 1, "旧的 .py 要被记进 skipped");
        let reason = reason_of(reg.report(), "old.py");
        assert!(reason.contains(".js"), "原因要说清只收 .js：{reason}");
        assert_chinese(&reason);
    }


    /// 验证：按 kind 分的两个子目录都会被扫描，且放错栏的文件被跳过并给原因。
    #[test]
    fn kind_subdirectories_are_scanned_and_must_match_manifest() {
        let tmp = TempDir::new("kind-dirs");
        let dir = tmp.path().join("plugins");
        fs::create_dir_all(dir.join("scraper")).expect("建 scraper 目录");
        fs::create_dir_all(dir.join("provider")).expect("建 provider 目录");
        write_scraper(&dir.join("scraper"), "netease.js", "netease");
        write_scraper(&dir.join("scraper"), "typo.js", "typo");
        write_manifest(
            &dir.join("provider"),
            "yt-dlp.js",
            r#"{"name":"yt-dlp","kind":"provider","protocol":1}"#,
        );
        // 放错栏：provider 写进了 scraper/
        write_manifest(
            &dir.join("scraper"),
            "wrong.js",
            r#"{"name":"wrong","kind":"provider","protocol":1}"#,
        );

        let reg = load(&dir, &work_root(&tmp));
        assert_eq!(
            reg.report().loaded,
            vec!["netease.js", "typo.js", "yt-dlp.js"],
            "子目录里的插件都要加载，顺序仍按偏好表 + 文件名"
        );
        assert_eq!(reg.plugins().len(), 2, "wrong.js 不该进刮削表");
        assert_eq!(reg.providers().len(), 1, "yt-dlp 必须进下载源表");
        let reason = reason_of(reg.report(), "wrong.js");
        assert!(reason.contains("目录名要和 kind 一致"), "{reason}");
    }

    /// 验证：刮削与下载源的文件名清单各自独立，不会因为文件名排序而互相串位。
    #[test]
    fn provider_and_scraper_file_lists_do_not_mix() {
        let tmp = TempDir::new("kind-split");
        let dir = tmp.path().join("plugins");
        fs::create_dir_all(dir.join("scraper")).expect("建 scraper 目录");
        fs::create_dir_all(dir.join("provider")).expect("建 provider 目录");
        // provider 的文件名排在 scraper 前面：旧实现会把两份清单切串
        write_manifest(
            &dir.join("provider"),
            "aaa.js",
            r#"{"name":"aaa","kind":"provider","protocol":1}"#,
        );
        write_scraper(&dir.join("scraper"), "zzz.js", "zzz");

        let reg = load(&dir, &work_root(&tmp));
        assert_eq!(reg.plugin_files(), vec!["zzz.js"]);
        assert_eq!(reg.provider_files(), vec!["aaa.js"]);
        assert_eq!(reg.plugins().len(), 1);
        assert_eq!(reg.providers().len(), 1);
    }
    /// 验证：用户拖过的顺序优先于默认规则，没被记录的文件排在后面（按文件名）。
    #[test]
    fn saved_order_wins_over_default_rules() {
        let tmp = TempDir::new("order-custom");
        let dir = tmp.path().join("plugins");
        fs::create_dir_all(&dir).expect("建插件目录");
        write_scraper(&dir, "netease.js", "netease");
        write_scraper(&dir, "qq.js", "qq");
        write_scraper(&dir, "new.js", "new");

        // 用户把 qq 拖到 netease 前面；new.js 没被记录过
        let order = vec!["qq.js".to_string(), "netease.js".to_string()];
        let reg = PluginRegistry::load(
            &dir,
            SandboxConfig::default(),
            work_root(&tmp),
            &order,
        );
        assert_eq!(
            reg.report().loaded,
            vec!["qq.js", "netease.js", "new.js"],
            "记录过的按用户的顺序，没记录的排最后"
        );
        let names: Vec<&str> = reg.plugins().iter().map(|p| p.meta.name.as_str()).collect();
        assert_eq!(names, vec!["qq", "netease", "new"], "执行器顺序同报告");
    }

    /// 验证：坏插件（清单缺失 / JSON 非法 / 协议不认）只进 skipped，不影响同一目录里的好插件加载；
    /// provider 是**另一条线**：单独收进 providers 表，不搅进刮削顺序。
    #[test]
    fn bad_plugins_are_skipped_without_breaking_the_rest() {
        let tmp = TempDir::new("skips");
        let dir = tmp.path().join("plugins");
        fs::create_dir_all(&dir).expect("建插件目录");

        write_scraper(&dir, "good.js", "good");

        // 完全没有清单块。
        fs::write(dir.join("nomarker.js"), "console.log('no manifest');
").expect("写无清单插件");
        // 有标记但 JSON 非法。
        write_manifest(&dir, "badjson.js", "{ 这不是 JSON");
        // 协议版本不认。
        write_manifest(
            &dir,
            "badproto.js",
            r#"{"name":"old","kind":"scraper","protocol":2}"#,
        );
        // provider：合法插件，但属于下载那条线（2026-11 起会单独装载）。
        write_manifest(
            &dir,
            "mb.js",
            r#"{"name":"mb","kind":"provider","protocol":1}"#,
        );

        let reg = load(&dir, &work_root(&tmp));
        let mut loaded = reg.report().loaded.clone();
        loaded.sort_unstable();
        assert_eq!(loaded, vec!["good.js", "mb.js"], "好插件与 provider 都要加载");
        assert_eq!(reg.plugins().len(), 1, "providers 不能混进刮削插件表");
        assert_eq!(reg.providers().len(), 1, "provider 单独一张表");
        assert_eq!(reg.report().skipped.iter().filter(|(n, _)| n == "mb.js").count(), 0);

        let mut skipped: Vec<&str> = reg
            .report()
            .skipped
            .iter()
            .map(|(name, _)| name.as_str())
            .collect();
        skipped.sort_unstable();
        assert_eq!(
            skipped,
            vec!["badjson.js", "badproto.js", "nomarker.js"]
        );

        for file in &skipped {
            let reason = reason_of(reg.report(), file);
            assert!(!reason.is_empty(), "{file} 的原因不能为空");
            assert_chinese(&reason);
        }
        assert!(
            reason_of(reg.report(), "nomarker.js").contains("标记"),
            "缺清单要说清是缺标记"
        );
        assert!(
            reason_of(reg.report(), "badjson.js").contains("JSON"),
            "JSON 非法要说明 JSON"
        );
        assert!(
            reason_of(reg.report(), "badproto.js").contains("协议"),
            "协议不认要说明协议"
        );
        // provider 不再进 skipped —— 它有了自己的表（见上面的断言）。
        // 但「类型不支持」这条分支仍要测：用 mv_provider 顶替。
        write_manifest(
            &dir,
            "mv.js",
            r#"{"name":"mv","kind":"mv_provider","protocol":1}"#,
        );
        let reg = load(&dir, &work_root(&tmp));
        assert!(
            reason_of(reg.report(), "mv.js").contains("mv_provider"),
            "类型不符要说明实际类型"
        );
    }

    /// 验证：目录不存在（或不是目录）→ 空报告，且不报错、不 panic。
    #[test]
    fn missing_directory_is_an_empty_report() {
        let tmp = TempDir::new("missing");
        let missing = tmp.path().join("no-such-plugins");
        let reg = load(&missing, &work_root(&tmp));
        assert!(reg.plugins().is_empty());
        assert!(reg.report().is_empty());
        assert_eq!(reg.report().skipped, Vec::<(String, String)>::new());

        // 路径存在但是普通文件：同样按「不是目录」处理成空报告。
        let file = tmp.path().join("not-a-dir");
        fs::write(&file, b"x").expect("写普通文件");
        let reg = load(&file, &work_root(&tmp));
        assert!(reg.report().is_empty());
        assert!(reg.report().skipped.is_empty());
    }

    /// 验证：隐藏文件被忽略，子目录不被当成插件（不递归）。
    #[test]
    fn ignores_hidden_files_and_subdirectories() {
        let tmp = TempDir::new("hidden");
        let dir = tmp.path().join("plugins");
        fs::create_dir_all(&dir).expect("建插件目录");

        write_scraper(&dir, ".hidden.js", "hidden"); // 合法清单，但文件名以 . 开头
        fs::create_dir_all(dir.join("sub")).expect("建子目录");
        write_scraper(&dir.join("sub"), "inner.js", "inner"); // 子目录里的不递归
        write_scraper(&dir, "real.js", "real");

        let reg = load(&dir, &work_root(&tmp));
        assert_eq!(reg.report().loaded, vec!["real.js"]);
        assert_eq!(reg.plugins().len(), 1);
        assert!(
            reg.report().skipped.is_empty(),
            "隐藏文件与子目录是「忽略」，不是「跳过（有原因）」：{:?}",
            reg.report().skipped
        );
        assert!(!dir.join("sub/inner.js").exists() || reg.plugins()[0].meta.name == "real");
    }

    /// 验证：每个插件都有自己的工作目录，且真被创建出来（插件要往这里写产物）。
    #[test]
    fn creates_one_work_dir_per_plugin() {
        let tmp = TempDir::new("workdir");
        let dir = tmp.path().join("plugins");
        fs::create_dir_all(&dir).expect("建插件目录");
        write_scraper(&dir, "a.js", "a");
        write_scraper(&dir, "b.js", "b");

        let work = work_root(&tmp);
        let reg = load(&dir, &work);
        assert_eq!(reg.plugins().len(), 2);
        for plugin in reg.plugins() {
            assert!(
                plugin.work_root.is_dir(),
                "工作目录必须被创建：{:?}",
                plugin.work_root
            );
            assert!(
                plugin.work_root.starts_with(&work),
                "工作目录必须落在 work_root 下：{:?}",
                plugin.work_root
            );
        }
        assert_eq!(reg.plugins()[0].work_root, work.join("a.js"));
        assert_eq!(reg.plugins()[1].work_root, work.join("b.js"));
        assert_eq!(reg.plugins()[0].sandbox, SandboxConfig::default());
    }

    /// 验证：工作目录建不出来时只跳过该插件（记中文原因），不 panic、不拖垮整体。
    #[test]
    fn unusable_work_root_skips_plugin_with_reason() {
        let tmp = TempDir::new("workfail");
        let dir = tmp.path().join("plugins");
        fs::create_dir_all(&dir).expect("建插件目录");
        write_scraper(&dir, "a.js", "a");

        // 把 work_root 位置占成一个普通文件 → create_dir_all 必定失败。
        let work = tmp.path().join("work-is-a-file");
        fs::write(&work, b"x").expect("占位文件");

        let reg = load(&dir, &work);
        assert!(reg.plugins().is_empty(), "建不出工作目录就不该算加载成功");
        assert!(reg.report().is_empty());
        assert_eq!(reg.report().skipped.len(), 1);
        let (name, reason) = &reg.report().skipped[0];
        assert_eq!(name, "a.js");
        assert!(reason.contains("工作目录"), "原因要指明工作目录：{reason}");
        assert_chinese(reason);
    }
}
