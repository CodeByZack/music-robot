# assets —— 品牌资产母版

## 换 logo

1. 替换 `logo.svg`（512×512 画布、满幅背景、内容落在中间 80%）
2. 跑 `make icons`

会重新生成 Web 端所有图标：

| 产物 | 尺寸 | 用途 |
|---|---|---|
| `apps/web/public/icon-192.png` | 192 | PWA |
| `apps/web/public/icon-512.png` | 512 | PWA |
| `apps/web/public/icon-maskable-512.png` | 512 | Android 自适应图标 |
| `apps/web/public/apple-touch-icon.png` | 180 | iOS 主屏 |

图标是**生成物但入库**（部署时直接取，不需要构建资产链）。

## 现在的 logo

占位图形：机器人机头 + 播放三角，配色跟主题（`#0a0a0a` / `#fafafa`）。
有正式设计稿后直接覆盖 `logo.svg` 即可，代码不用动。
