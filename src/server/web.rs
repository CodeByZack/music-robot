//! 把前端产物（`apps/web/dist`）当静态资源发给浏览器。
//!
//! 表由 `build.rs` 生成（`include!` 进来），所以**编译期就固化在二进制里**：
//! 交付的时候 `music-robot` 一个文件就能既当 API 又当网页。
//!
//! 规则：
//! * `/api/*` 永远不在这里兜底（未知接口仍然回 JSON 404，不能回一个 HTML 壳子）；
//! * 命中文件 → 原样返回，`/assets/*` 是带哈希的产物，可以长缓存；
//! * 没命中且是个前端路由（`/settings/requests`、`/songs/3/edit`）→ 回 index.html；
//! * 没有打包产物时（纯后端开发）→ 当这里不存在，照旧 404。

include!(concat!(env!("OUT_DIR"), "/web_assets.rs"));

/// 有没有把前端打进来（没跑过 pnpm build 时为 false）。
pub fn has_bundle() -> bool {
    !FILES.is_empty()
}

/// 按路径找文件；返回（字节, Content-Type）。
pub fn lookup(path: &str) -> Option<(&'static [u8], &'static str)> {
    let want = path.trim_start_matches('/');
    let want = format!("/{want}");
    FILES
        .iter()
        .find(|(url, _)| *url == want)
        .map(|(url, bytes)| (*bytes, mime_of(url)))
}

/// index.html（前端路由的兜底）。
pub fn index() -> Option<&'static [u8]> {
    FILES.iter().find(|(url, _)| *url == "/index.html").map(|(_, b)| *b)
}

/// 扩展名 → Content-Type。只要这份清单覆盖 dist 里真实出现的类型即可，
/// 不为一个不存在的类型引入 mime 依赖。
fn mime_of(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" | "webmanifest" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mime_covers_what_the_bundle_ships() {
        assert_eq!(mime_of("/index.html"), "text/html; charset=utf-8");
        assert_eq!(mime_of("/assets/x-abc.js"), "text/javascript; charset=utf-8");
        assert_eq!(mime_of("/assets/x.css"), "text/css; charset=utf-8");
        assert_eq!(mime_of("/a.woff2"), "font/woff2");
        assert_eq!(mime_of("/a.bin"), "application/octet-stream");
    }
}