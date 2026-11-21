# apps/web —— PC 端 Web 架构

Vite + React 19 + TypeScript + Tailwind v4 + shadcn（base-nova / Base UI）。
只做界面与宿主适配，**业务逻辑一律在 `packages/core`**。

**边界**：这里不写业务规则（放 core 或后端），也不碰数据库。

## 文件地图

```
apps/web/
├── index.html            # 挂载点 + PWA meta
├── vite.config.ts        # /api 与 /assets 代理到 127.0.0.1:8080
├── components.json       # shadcn 配置（base-nova 预设）
├── playwright.config.ts  # e2e 配置（起隔离后端）
├── public/               # 原样拷贝：fonts/（3 个 woff2）、PWA 图标、manifest
├── e2e/                  # 8 条流程 spec + helpers.ts
└── src/
    ├── main.tsx          # 挂载
    ├── app.tsx           # 路由表 + 全局外壳（Shell + PlayerBar + Toast）
    ├── global.css        # 设计令牌（oklch）+ Tailwind v4 入口
    ├── adapters/         # core 的宿主实现：token-store.web.ts / audio.web.ts
    ├── components/       # 31 个项目自研组件
    │   └── ui/           #   22 个 shadcn 底层组件（button/badge/dialog/sidebar/…）
    ├── hooks/            # use-mobile.ts（响应式断点）
    ├── lib/              # 11 个：client（API 装配）· session · player · use-paged ·
    │                     #        use-async · scroll-memory · density · format · utils …
    └── pages/            # 16 个页面
        ├── settings/     #   7 个分节 + requests/（3 张点歌管理卡片）
        └── tag-edit/     #   4 块子组件：cover-editor / parts / scrape-suggestions / sync-dialog
```

## 依赖方向

```
pages ─→ components ─→ lib ─→ adapters ─→ @music-robot/core
  └──────────────────────────────→ lib/client（唯一的 API 出口）
```

`lib/player.tsx` 是全局单例：播放状态、队列、Media Session 都只在这里，
组件通过 `usePlayer()` 读，不许自己 new 一个 `<audio>`。

## 不能破的

1. **`components/ui/` 是 shadcn 底料，尽量不改**（改了就失去上游更新能力）。定制写在包装层。
   两边有 5 组同名文件（button / dialog / skeleton / toast / toggle），
   外层是项目语义、`ui/` 是底层。
2. **颜色只用 `oklch` 令牌**：TS/TSX 里十六进制色值现在是 0 个，别开这个口子。
3. **图标只有两个来源**：`lucide-react`，以及 `components/transport-icons.tsx`
   （播放/暂停/上下首是自绘 16 格实心图形）。内联 `<svg>` 全仓只有这 4 个。
4. **请求走 `lib/client.ts`**；媒体 URL 走 `resolveMediaUrl`（宿主接缝，将来换端只改这里）。
5. **列表用 `lib/use-paged`**（模块级缓存 + `initialLoading`），自己写 `useEffect + loading`
   会把“切页闪骨架屏”的毛病带回来。
6. **加 UI 依赖先问**（表格、日期、动画库都不在依赖里）。

## 改之前先读

- 界面规则、间距、动效、加载态 → `docs/design.md`
- API 与 401 → `src/lib/client.ts` 头注释
- 播放与队列 → `src/lib/player.tsx` 头注释
- 分页与缓存 → `src/lib/use-paged.tsx`

## 验证

```bash
pnpm -C apps/web typecheck     # 类型（./harness/init.sh --quick 已含）
pnpm --filter @music-robot/web dev    # http://127.0.0.1:5173
cd apps/web && npx playwright test    # e2e —— 只有用户要求时跑
```
