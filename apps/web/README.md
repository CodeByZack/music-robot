# apps/web —— PC 端（主界面）

Vite + React 19 + TypeScript + Tailwind v4 + React Router + shadcn（base-nova / Base UI）。
业务逻辑全部来自 `@music-robot/core`，这里只放界面与宿主适配。

**文件地图与硬约束见 [ARCHITECTURE.md](ARCHITECTURE.md)；设计规则见 [../../docs/design.md](../../docs/design.md)。**

## 跑起来

```sh
pnpm install                            # 仓库根
pnpm --filter @music-robot/web dev      # http://127.0.0.1:5173
```

开发时 `/api` 由 Vite 代理到 `http://127.0.0.1:8080`（见 `vite.config.ts`，后端换端口改那一行）。

## 现在有什么

- **16 个页面**：首页 / 音乐库 / 专辑列表 / 单专辑 / 歌手列表 / 单歌手 / 歌单列表 / 单歌单 /
  搜索 / 收藏 / 统计 / 正在播放 / 登录 / 设置（7 个分节）/ 标签编辑 / 候选审核
- **底部播放条**：真 Range 流式、按需转码、Media Session（macOS 的「正在播放」）
- **设置页**：曲库根、插件上传与拖动排序、刮削开关与批次、点歌管理、问题报告、用户
- **PWA**：可安装（manifest + 192/512 图标）；**刻意不做 service worker** —— 数据全在服务端，
  离线没有意义

## 两条不变式

1. **业务逻辑写进 `packages/core/`（或后端）**，这里只放 UI 与适配器。
2. **`components/ui/` 是 shadcn 底料，尽量不改**；样式定制写在 `components/` 的包装层。

其余约束（颜色只用令牌、图标两个来源、列表走 `use-paged`）见 [ARCHITECTURE.md](ARCHITECTURE.md)。
