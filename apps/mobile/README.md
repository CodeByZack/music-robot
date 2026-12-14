# music-robot mobile

Expo SDK 58 / React Native 0.88 的消费端 App：连接自建音乐库，浏览、搜索、播放、收藏、歌单与历史。

**状态：页面已接真 API；JS ThemeProvider 支持 light / dark / system（默认 dark）；
封面、音频、歌词已做本地缓存；iOS / Android 构建通过。** 设计稿与交互原型见
[`docs/mobile-design.md`](../../docs/mobile-design.md) 和 [`docs/mobile-prototype/`](../../docs/mobile-prototype/)。

## 跑起来

需要 Node 20+、pnpm、Xcode（iOS）或 Android Studio。首次会 `prebuild` 生成 `ios/` / `android/`，
这两个目录是 CNG 产物，**不入库**。

```bash
pnpm install
pnpm -C apps/mobile ios        # expo run:ios，后台播放 / 锁屏需要 dev build
pnpm -C apps/mobile android    # expo run:android
```

Expo Go 不够：`expo-audio` 的后台播放和锁屏控制依赖 config plugin，必须 dev build。

## 验证

```bash
pnpm -C apps/mobile typecheck
cd apps/mobile && npx expo export --platform ios --platform android
```

## 结构

```
app/                      expo-router 路由（文件即页面）
  (app)/(tabs)/           首页 / 曲库 / 搜索 / 我的
  (app)/player.tsx        全屏播放器（歌词覆盖封面）
  (app)/queue.tsx         队列半屏 modal
  (app)/album|artist|...  详情页
src/
  theme.ts                JS light/dark palette、字号、间距
  lib/theme-mode.tsx      ThemeProvider：light / dark / system
  lib/session.tsx         登录、SecureStore、401 → /api/auth/refresh → 重试
  lib/player.tsx          QueueState（core）↔ AudioPlaylist（expo-audio）
  lib/queries.ts          一次性读取 / 分页列表 hooks（SWR）
  lib/query-cache.ts      SWR 持久缓存（歌词、列表等）
  lib/audio-cache.ts      音频本地缓存（1.5GB LRU）
  lib/media.ts            媒体 URL、鉴权、封面本地缓存
  components/             壳、封面、行、弹层、播放器控件
  adapters/               SecureStore TokenStore 适配
```

## 几条不能破的约定

- **服务地址来自用户输入**，不要写死 IP；登录成功后单独记住上次地址，退出只清账号。
- **媒体请求带 Authorization 头**（`expo-audio` source.headers / RN `Image` source.headers），
  不依赖 Web 的 `mr_media` cookie。
- **队列真源在 `@music-robot/core` 的 QueueState**；AudioPlaylist 只负责出声，
  `trackChanged` 再把 cursor 同步回来。
- **歌词只有纯文本时不要伪装逐行同步**：`timed_lyrics` 为空就显示可滚动纯文本。
- 旧服务端没有 `/api/auth/refresh`（404）：移动端按不可用降级，不要因此把用户踢下线。
- **颜色由 JS ThemeProvider 管**，默认 dark，不依赖系统外观；组件不要写平台动态色。

## 已知限制

- 移动端只做消费端；扫描、刮削、改标签、用户管理仍在 Web。
- 已缓存歌曲列表可离线播放；当前播放中的流不会中途切换成本地文件，缓存从下次队列构建生效。
- 音乐库没有「点歌」入口（v1 范围外）。
- 后端需要手机能访问到的地址；局域网 HTTP 已通过 iOS ATS / Android cleartext 放行。
