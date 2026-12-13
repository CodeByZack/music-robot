# 移动端设计原型（可交互）

390×844 的暗色手机原型，纯 HTML/CSS/JS，**零依赖、零构建**。点着走完整条主链路：
连接 → 首页 → 曲库 → 专辑 → 歌手 → 搜索 → 播放页 → 队列 → 歌单 → 收藏/历史 → 我的。

设计说明在 [../mobile-design.md](../mobile-design.md)；截图在 [shots/](shots/)。

## 怎么打开

从**仓库根**起一个静态服务器（推荐，字体和图标才不会被 file:// 拦住）：

```bash
python3 -m http.server 4173
# 浏览器打开 http://127.0.0.1:4173/docs/mobile-prototype/
```

直接双击 `index.html` 也能点，但 Chrome 可能因 file:// 限制不加载 Geist 字体和 App 图标，
会回落到系统字体（版式不受影响）。

## 路由

| hash | 屏幕 |
|---|---|
| `#/connect` | 连接 / 登录 |
| `#/home` | 首页 |
| `#/library`（`?tab=songs|albums|artists`） | 曲库三分段 |
| `#/album/:id` | 专辑详情 |
| `#/artist/:id` | 歌手详情 |
| `#/search`（`?q=`） | 搜索 / 结果 |
| `#/player`（`?lyrics=1`） | 播放页 / 歌词 |
| `#/queue` | 播放队列 Sheet |
| `#/playlists` | 我的歌单 |
| `#/playlist/:id` | 歌单详情 |
| `#/collection`（`?tab=favorites|history`） | 收藏 / 历史 |
| `#/me` | 我的 |

状态截图用参数：`#/library?state=empty`、`#/library?state=error`。

## 能点的地方

- 底部 4 个 Tab、所有卡片 / 行 → 进详情
- 歌曲行、专辑/歌单的「播放全部」→ 打开播放页（播放状态会同步到 Mini Player）
- 播放页：暂停/继续、上一首/下一首、收藏（实心红心）、队列
- 播放页歌词：点封面 / 右下角「歌词」/ 底部「词」按钮 → 歌词在封面位置展开（标题不动）；
  点右上角箭头（或「词」）再收起。歌词不套卡片，上下渐隐。
- 队列：点行跳播、清空/关闭
- 歌曲行 ⋯ → 底部动作单（下一首播放 / 收藏 / 添加到歌单 / 查看专辑）
- 搜索：输入过滤、点最近搜索 chip
- 我的：退出登录回连接页

首页「最近播放」是横向滚动，右边缘露半张卡是刻意的。

## 截图

```bash
node docs/mobile-prototype/render-shots.mjs          # 19 张 → shots/
CHROME_BIN="/Applications/Chromium.app/Contents/MacOS/Chromium" node ...
```

用本机 Chrome 的 DevTools Protocol 固定 390×844 视口、2x 像素密度，不依赖 Playwright；
截图脚本会拉起一个临时 Chrome，跑完关掉。

## 与真机的差异（提前说）

- 字体行高、滚动惯性、键盘行为在 RN 上会有细微差别；原型只用 flex / 固定像素 / SVG 这类
  RN 可表达的东西，没有 CSS grid 之外的布局（网格式排布在 RN 用 flex-wrap 实现）。
- 原型没有下拉刷新、没有网络请求、没有播放器；数据是写死的，只表达版式与状态。
- 安全区按 iPhone 14/15 的 47 / 34 固定；Android 实现时用 `react-native-safe-area-context`。

## 文件

```
mobile-prototype/
├── index.html          # 手机壳 + 状态栏 + 挂载点
├── app.css             # 令牌 / 组件 / 各屏样式
├── app.js              # 路由 + 假数据 + 渲染 + 交互
├── render-shots.mjs    # Chrome CDP 截图
└── shots/              # 19 张 780×1688
```
