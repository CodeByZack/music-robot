# packages/core —— 两端共用的逻辑

前后端的 **TypeScript 业务层**：HTTP 客户端、播放队列状态机、REST 契约类型、标签同步。
Web 用它，将来的移动端也用它。

**唯一的铁律：这里不出现宿主 API。**

## 文件地图

```
packages/core/
├── package.json      # dependencies 是空的（零运行时依赖）
├── tsconfig.json
└── src/
    ├── index.ts          # barrel：对外只从这里进
    ├── http.ts           # fetch 封装：JWT 头、401 回调、错误归一成 ApiError
    ├── api/index.ts      # 各端点的薄封装（495 行）
    ├── types.ts          # REST 契约类型（815 行，字段从后端 json! 逐个抄）
    ├── player-queue.ts   # 播放队列状态机（顺序 / 随机 / 单曲循环 / 列表循环）
    ├── tag-sync.ts       # 标签改动的差异计算（clearedFields）
    ├── token-store.ts    # TokenStore 接口 + 内存实现
    └── *.test.ts         # 3 个测试：http / player-queue / tag-sync
```

## 为什么这么切

判据一句话：**这段代码在 Node 里能跑吗？** 能跑就放这儿，不能就留在宿主。

| 禁止出现 | 因为 |
|---|---|
| `react` / `react-dom` | UI 两端各写各的 |
| `window` / `document` / `localStorage` | Web 有，RN 没有 |
| `<audio>` / `HTMLMediaElement` | Web 用 `<audio>`，RN 用 `expo-audio` |
| `import.meta.env` | Vite 专有；配置由宿主注入 |

碰宿主的部分走 `apps/<app>/src/adapters/`：Web 已有 `token-store.web.ts`、`audio.web.ts`。
加移动端时 `core` 一行逻辑都不用改。

## 不能破的

1. **零运行时依赖**。为一件小事往里加包，等于逼两个平台都装它。
2. **不建 `dist`**：直接导出 TS 源码，Vite 和 Metro 都能编。
3. **测试不带框架**：Node 内置 runner + 原生类型擦除（Node ≥ 22.6）。
4. **`types.ts` 的字段是从后端 `json!` 逐个抄的**，改字段先去后端核对，别照感觉补。
5. **`http.ts` 是手写转写层**：改它必须对着**真服务**验（这个项目上已经错过 6 次）。

## 改之前先读

`src/index.ts` 的 barrel 注释、`src/http.ts` 的错误归一逻辑、`src/api/index.ts` 的端点分组。

## 验证

```bash
cd packages/core && node --test 'src/**/*.test.ts'
```
