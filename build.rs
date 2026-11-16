//! 把 `apps/web/dist` 打进二进制（交付时只有一个可执行文件）。
//!
//! 为什么用 build.rs 而不是加一个 embed crate：这里只需要「把文件读成字节数组」这一件事，
//! 生成的代码就是一张 `&[(&str, &[u8])]` 表，标准库足够。
//!
//! dist 不存在（没跑过 `pnpm build`，或纯后端开发）时，表就是空的 ——
//! 服务端会退回「只有 API、没有页面」的老行为，开发时照旧用 Vite。

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn main() {
    let dist = Path::new("apps/web/dist");
    println!("cargo:rerun-if-changed={}", dist.display());

    let mut entries: Vec<(String, PathBuf)> = Vec::new();
    collect(dist, dist, &mut entries);
    entries.sort();

    let mut code = String::from("/// 由 build.rs 生成：URL 路径 → 文件字节。\npub static FILES: &[(&str, &[u8])] = &[\n");
    for (url, path) in &entries {
        code.push_str(&format!(
            "    ({:?}, include_bytes!({:?})),\n",
            url,
            // include_bytes! 的相对路径是相对**生成文件**所在目录（OUT_DIR），
            // 所以这里必须给绝对路径，否则编译期找不到文件。
            path.canonicalize().unwrap_or_else(|_| path.clone()).to_string_lossy()
        ));
    }
    code.push_str("];\n");

    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR")).join("web_assets.rs");
    fs::write(&out, code).expect("写 web_assets.rs");
}

fn collect(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(read) = fs::read_dir(dir) else { return };
    for entry in read.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(root, &path, out);
        } else {
            let rel = path.strip_prefix(root).unwrap_or(&path);
            let url = format!("/{}", rel.to_string_lossy().replace('\\', "/"));
            out.push((url, path));
        }
    }
}