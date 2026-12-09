# deploy —— 发布产物

**`linux-*/`、`darwin-*/`、`*.tar.gz` 是构建产物，不入库**（见仓库根 `.gitignore`）。
`deploy/fpk/` 是源码（manifest、生命周期脚本、图标），和本文件一起进版本控制。

## 一键命令

| 命令 | 作用 |
|---|---|
| `make dev` | 后端 + Vite 一起起（开发用，不产生产物） |
| `make icons` | 由 `assets/logo.svg` 重生成全站图标 |
| `make release` | 本机（macOS）release 二进制，`target/release/` |
| `make package` | **全平台**：linux-amd64 + linux-arm64 + darwin-universal（3 个产物） |
| `make package-linux` | 只打 Linux 双架构 |
| `make package-linux-amd64` / `package-linux-arm64` | 只打一个 Linux 架构 |
| `make package-macos` | 只打 macOS 通用二进制（Apple Silicon + Intel） |
| `make package-fpk` | 飞牛 fnOS 的 `.fpk`（`ARCH=arm\|x86`，默认按本机架构，见 [fpk/](fpk/README.md)） |
| `make package-windows` | 暂不支持，会打印原因并失败 |
| `make clean` | 清掉本目录产物（含 fpk 的 dist），保留本文件与 fpk 源码 |

底层是 `scripts/package.sh`：前端 `pnpm build` → Linux 走 `cargo zigbuild`（glibc 2.28）、
macOS 走两个 target 再 `lipo` 合成通用二进制 → 组装目录 → `SHA256SUMS` → `tar.gz`。

## 布局

```
deploy/
├── README.md                      # 本文件（入库）
├── linux-amd64/                   # x86_64 产物目录
│   ├── music-robot                # 单二进制（前端已内嵌）
│   ├── env.example                # 复制成 .env 生效
│   ├── README.md                  # 给最终用户的说明
│   ├── LICENSE-MIT / LICENSE-APACHE
│   └── SHA256SUMS                 # 上面三个文件的校验和
├── linux-arm64/                   # aarch64，结构同上
├── darwin-universal/              # macOS 通用二进制（arm64 + x86_64）
├── music-robot-<版本>-linux-amd64.tar.gz
├── music-robot-<版本>-linux-arm64.tar.gz
├── music-robot-<版本>-darwin-universal.tar.gz
└── fpk/                           # 飞牛 fnOS 应用包源码（入库）
    ├── manifest / ICON*.PNG / app/ui/
    ├── cmd/ wizard/ config/
    ├── build-fpk.sh
    └── dist/music-robot-<版本>-<arch>.fpk   # 产物，不入库
```

**目录与 tar.gz 是同一份东西**：tar 就是 `tar czf ... -C deploy linux-amd64`。
目录留着方便本地直接试；压缩包用于分发（8.3M → 3.6M）。

## 包内文件为什么不止一个二进制

- `music-robot` 单独就能跑（`./music-robot serve --port 8080`），其余总计约 13 KB
- `env.example`：复制成 `.env` 即生效（`serve` 用 dotenvy 读 cwd 及父目录）
- `LICENSE-*`：双许可分发时**必须**随附，不是可选项
- `SHA256SUMS`：`shasum -a 256 -c SHA256SUMS` 自检

数据目录（`MR_DATA_DIR`，默认 `~/.local/share/music-robot`）里装的是：
`music.db`、`covers/`、`logs/`、`transcode/`、`plugins/`、`jwt.secret`。
**升级时别把数据目录一起替换**，只换二进制与随包文件。

## macOS 产物

`make package-macos` 产出的 `darwin-universal/` 是 **Mach-O 通用二进制**
（`lipo` 合了 arm64 + x86_64 两个 slice，16 MB，压缩后 7 MB）。可以直接在这台 Mac 上跑，
和 `linux-*` 的 ELF 不是一回事（在 macOS 上跑 Linux 产物只会得到 `exec format error`）。

- 未签名：首次运行可能被 Gatekeeper 拦。右键 →「打开」，或
  `xattr -d com.apple.quarantine ./music-robot`
- 部署目标 macOS 12+；Apple Silicon 与 Intel 都能跑

## Windows（暂不支持）

能加构建目标，但**现在编译不过**（28 个错误）。原因不是打包，是代码里有 Unix 专属系统调用：
`src/plugin/sandbox.rs` 的 `pre_exec` / `setrlimit` / `prctl`、`src/watcher/` 的 inotify、
文件权限与符号链接处理等，共 **12 个文件、139 处**。

要支持得先移植：sandbox 在 Windows 下降级成 no-op（并在日志里说清楚）、watcher 换轮询、
权限相关按平台分支。记在 `harness/feature_list.json` 的 feat-017。

## 版本与 glibc

- 版本号取自 `Cargo.toml` 的 `version`（可用 `VERSION=0.2.0 make package` 覆盖）
- glibc 目标默认 **2.28**（`GLIBC=2.31 make package` 可改）；飞牛是 Debian 12，够用

## 交叉编译依赖

```sh
cargo install cargo-zigbuild
rustup target add x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu
```

再加一个 **zig**（实测 0.15.2）：

```sh
brew install zig    # 或者从 https://ziglang.org/download/ 下 tar.xz
```

brew 在国内网络经常卡在它自己的 portable-ruby 上；卡住就直接下官方包，解到
`~/.local/zig/<版本>/`，再 `ln -sf .../zig ~/.cargo/bin/zig`（`~/.cargo/bin` 已在 PATH）。

## 用

```sh
tar xzf music-robot-0.1.0-linux-arm64.tar.gz
cd linux-arm64
MR_DATA_DIR=./data ./music-robot serve --host 0.0.0.0 --port 8080
```

可选依赖 `ffmpeg` / `ffprobe`：只有按需转码与 ffprobe 双通道需要，不装也能跑。

## 飞牛 fnOS（`.fpk`）

原生应用包（非 Docker）：`make package-fpk` → `deploy/fpk/dist/music-robot-<版本>-<arch>.fpk`，
在飞牛应用中心手动安装。目录结构、fnpack 版本、数据目录与曲库说明见 [fpk/README.md](fpk/README.md)。

## 还没做的

- GitHub Actions + tag 触发 GitHub Releases（见 `harness/feature_list.json` 的 feat-016）
- fpk 的应用签名（上架应用中心需要开发者证书）
