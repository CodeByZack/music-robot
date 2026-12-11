# deploy/fpk —— 飞牛 fnOS 应用包

把 music-robot 打成一个可在飞牛应用中心手动安装的 `.fpk`（**原生应用**，不是 Docker）。

打包方式参考了同作者的 [media-robot](https://github.com/CodeByZack/media-robot) 的 `deploy/fpk/`，
但 music-robot 是**单二进制**（前端已 embed），所以没有 node_modules、也没有 `app/server` 那层目录。

**唯一的外部依赖是 Node.js 运行时**：插件（刮削 / 下载源）都是 `.js` 脚本。
manifest 里 `install_dep_apps = nodejs_v24` 让飞牛在安装时自动把运行时装上，
`cmd/main` 启动时再把 `/var/apps/nodejs_v*/target/bin` 补进 PATH —— fnOS **不会**
把依赖应用的 bin 目录塞进系统 PATH，这一步每个 app 都得自己做（参考 media-robot 的
`deploy/fpk/cmd/main`）。

## 目录结构

```
deploy/fpk/
├── manifest            # 应用元数据：端口 8080、platform=arm|x86、ctl_stop
├── ICON.PNG            # 应用中心包图标 64×64（make icons 生成，圆角）
├── ICON_256.PNG        # 256×256
├── app/
│   └── ui/
│       ├── config      # 桌面入口（浏览器新标签页打开 http://<NAS>:8080）
│       └── images/     # 入口图标 icon_{0}.png（64 / 256）
├── config/
│   ├── privilege       # run-as: package
│   └── resource        # data-share: music-robot/music（曲库默认目录）
├── cmd/
│   ├── main            # start / stop / status
│   └── *_init / *_callback  # install / upgrade / uninstall / config 回调（空实现）
├── wizard/
│   ├── install         # 安装说明（桌面入口 + 端口 + 曲库）
│   └── uninstall       # 卸载说明（数据保留）
├── build-fpk.sh        # 一键构建 + fnpack 打包
└── README.md
```

## 构建

前置：

1. **fnpack 1.2.0**（官方工具，不是 npm 包）：
   ```bash
   # macOS（Apple Silicon）
   curl -o /tmp/fnpack https://static2.fnnas.com/fnpack/fnpack-1.2.0-darwin-arm64
   chmod +x /tmp/fnpack
   # Linux：把 darwin-arm64 换成 linux-amd64 / linux-arm64
   # 放进 PATH，之后直接 `make package-fpk` 就行：
   install -m 0755 /tmp/fnpack ~/.cargo/bin/fnpack
   ```
   > 钉 1.2.0 是照抄 media-robot 的结论：1.2.1 打包会把源里的符号链接改写成指向自身的死链，
   > fnOS 安装器会报 10234「设置目录权限失败」。music-robot 包里没有符号链接，理论上不受影响，
   > 但没必要冒险，两边用同一个版本。
2. **zig + cargo-zigbuild**：Linux 交叉编译用，见 [../README.md](../README.md) 的「交叉编译依赖」。

打包：

```bash
# 默认架构按 uname 探测（arm64→arm / x86_64→x86）
FNPACK_BIN=/tmp/fnpack ./deploy/fpk/build-fpk.sh

# 指定架构 / 版本 / 路径
ARCH=x86 FNPACK_BIN=/tmp/fnpack ./deploy/fpk/build-fpk.sh
VERSION=0.2.0 FNPACK_BIN=/tmp/fnpack ./deploy/fpk/build-fpk.sh

# 或者走 Makefile（fnpack 已在 PATH 时不用带 FNPACK_BIN）
make package-fpk
ARCH=x86 make package-fpk
```

脚本做的事：

1. 复用 `scripts/package.sh <target>`：前端 build → `cargo zigbuild`（glibc 2.28）→ `deploy/linux-*`
   —— 与 tar.gz 用**同一份二进制**，不会出现两种产物行为不一致。
2. 在 `.build/` 里组装一份临时副本（**源码不动**）：复制 manifest / cmd / config / wizard /
   图标 / app/ui，再放入二进制并补执行位。
3. 按本次的 `ARCH` / `VERSION` 改写 `.build/manifest`，并自检写进去了。
4. 在 `.build/` 里 `fnpack build`，产物移到 `dist/music-robot-<VERSION>-<ARCH>.fpk`。

`.build/` 与 `dist/` 都在 `.gitignore` 里；连续跑 `ARCH=arm` / `ARCH=x86` 会同时留下两个包。

## 安装

飞牛应用中心 → 手动安装 → 选 `dist/music-robot-<版本>-<架构>.fpk`
（NAS 是 x86 选 `-x86.fpk`，ARM 选 `-arm.fpk`；装错架构会直接失败）。

装好后：

- 从飞牛桌面打开 **Music Robot**，或浏览器访问 `http://<NAS地址>:8080`
- 首次打开会要求创建管理员账号（第一个注册的用户就是 admin）

## 数据与曲库

| 内容 | 位置 |
| --- | --- |
| 数据库 / 封面 / 转码缓存 / 日志 / 插件 / jwt.secret | `${TRIM_PKGVAR}`（`/volX/@appdata/music-robot`） |
| 运行日志 | `${TRIM_PKGVAR}/music-robot.log` |
| PID | `${TRIM_PKGVAR}/music-robot.pid` |
| 曲库默认目录 | 共享目录 `music-robot/music`（`config/resource` 声明，安装时创建） |

**升级/更新 fpk 不会清空 `TRIM_PKGVAR`**，账号、播放记录、设置都会保留。

想用 NAS 上已有的音乐文件夹，有两种办法：

1. 把音乐放进应用共享目录 `music-robot/music`（安装后自动创建，默认曲库根）。
2. 在 fnOS 的应用设置里给 music-robot 授权现有目录，然后到 Music Robot 的
   设置页 → 音乐库 → 添加路径。

> 曲库根只在**第一次启动**时用 `MR_MUSIC_DIR` 播种，之后以数据库为准 —— 换目录请走设置页，
> 不要只改 `cmd/main`。

## 运行方式

`cmd/main` 负责 start / stop / status：

- 端口：`${TRIM_SERVICE_PORT:-8080}`，监听 `0.0.0.0`（manifest `service_port=8080`）
- `MR_DATA_DIR=${TRIM_PKGVAR}`
- `MR_MUSIC_DIR=${TRIM_DATA_SHARE_PATHS%%:*}`（第一个共享目录）
- 启动后等 1 秒确认进程还活着；立刻退出时 start 返回失败并把日志尾部写进 `TRIM_TEMP_LOGFILE`

## 升级

1. 改代码 → `VERSION=x.y.z make package-fpk`（或用 `ARCH=` 出另一个架构）
2. 应用中心 → Music Robot → 更新 → 选新 `.fpk`
3. 数据保留，服务自动重启

## 图标

`make icons` 会由 `assets/logo.svg` 重新生成 `ICON.PNG` / `ICON_256.PNG` 与
`app/ui/images/icon_{64,256}.png`。飞牛要求图标主体是**圆角矩形**，母版是满幅方图，
所以这一步用 Python + Pillow 补圆角（没装 Pillow 时脚本会跳过并提示，其它图标不受影响）。
