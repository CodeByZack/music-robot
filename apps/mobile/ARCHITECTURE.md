# apps/mobile 架构

## 依赖方向

```
app/ 页面 ──→ src/components ──→ src/lib/player / session ──→ @music-robot/core
    │                                   │
    └──→ src/lib/queries ───────────────┘
```

页面不直接 `fetch`，一律走 `useSession().api`（core 的 Api 客户端）。`src/lib/session.tsx` 注入的
fetch 负责 401 续期；页面只关心「成功 / 报错」。

## 会话

- 令牌：`expo-secure-store`，key `mr.token`；内存缓存让 core 的同步 TokenStore 可用。
- 元数据：AsyncStorage `mr.session`（serverUrl / expiresAt / user）。
- 401：先 `POST /api/auth/refresh`（带当前令牌）→ 成功替换头重试一次；404/失败 → 原 401 上交，
  最终由 `onUnauthorized` 清会话回连接页。
- 回前台：距过期 ≤10 分钟时主动续一次。

## 播放

- `QueueState` 是唯一真源：order / cursor / mode。
- 每次队列变化重建 `AudioPlaylist`（最多 300 首），`skipTo(cursor)` 对齐原生索引。
- 原生上一首/下一首/锁屏触发 `trackChanged` → 同步 cursor 与当前曲目。
- 历史：切歌 / 卸载时把本次已听毫秒数 POST 到 `/api/history`，>1s 才记。
- 队列快照存 AsyncStorage `mr.queue`，重开 App 恢复为暂停态，不自动出声。

## 媒体鉴权

`/api/stream/:id` 与封面都接受 `Authorization: Bearer`。移动端：

```ts
{ uri: serverUrl + '/api/stream/' + id, headers: { Authorization: 'Bearer ' + token } }
```

锁屏封面需要 file URI，`cacheCover` 下载到 cache 目录后交给 `updateLockScreenMetadata`。

## 路由

```
/connect
/(app)/(tabs)/index | library | search | me
/(app)/album/[id] | artist/[name]
/(app)/playlists | /(app)/playlist/[id] | /(app)/collection
/(app)/player   全屏 card（从下往上推入，不是 sheet）
/(app)/queue    transparent modal
```

`(app)/_layout` 做登录守卫；`connect` 在 group 外。

## 样式

`src/theme.ts` 的 hex 令牌 + `StyleSheet.create`，不引 NativeWind；深色唯一主题。
字体用系统字体（iOS SF / Android Roboto），不加载 woff2。
