# 设计规范

> 本文只描述**现在**的规则。旧配色（石墨暖白、ink-2/3/4、--app-bg 渐变）已全部废弃，
> 不再保留历史取值 —— 想换回去，看 git 历史，不要在这里加回来。

## 0. 一句话

界面 = **shadcn 标准主题（base-nova / Base UI）+ Tailwind v4 + Geist**，单暗色主题，
只有一套语义变量。业务代码不写 hex、不发明颜色名。

## 1. 主题与变量

- 位置：`apps/web/src/global.css`。变量只有两组：`:root`（亮，shadcn 原值）和
  `.dark`（暗，当前唯一使用的一套）；`index.html` 的 `<html class="dark">` 决定走暗色。
- 亮色**能跑但没打磨**：2026-11-21 实测去掉 `dark` 后音乐库页可读（白底黑字、主按钮黑底白字、
  徽标与红心正常），颜色全部来自 token。要正式支持亮色，还需要逐页过一遍对比度与
  「盖在封面图上」的那几处（见 §1 规则 5），以及给 `<html>` 加一个切换开关。
- 业务代码只写标准 utility：`bg-background` `text-foreground` `bg-card` `bg-popover`
  `bg-primary` `text-muted-foreground` `border-border` `ring-ring` `text-destructive` …
- **不要**再出现 `text-ink` / `bg-surface` / `border-line-weak` / `bg-accent-strong`
  这类旧名字；弱文字用透明度：`text-foreground/70`、`text-foreground/40`。

| 变量 | 暗色默认值 | 用途 |
|---|---|---|
| `--background` | `oklch(0.145 0 0)`（≈ #0a0a0a） | 页面底 |
| `--foreground` | `oklch(0.985 0 0)` | 正文 / 图标 |
| `--card` | `oklch(0.205 0 0)` | 面板、卡片、对话框卡面 |
| `--popover` | `oklch(0.205 0 0)` | 菜单、浮层 |
| `--primary` | `oklch(0.922 0 0)` | 实心主操作、进度、当前项 |
| `--primary-foreground` | `oklch(0.205 0 0)` | 实底上的字 |
| `--secondary` / `--muted` / `--accent` | `oklch(0.269 0 0)` | 静态浅底 / 弱底 / 悬停底 |
| `--muted-foreground` | `oklch(0.708 0 0)` | 次级说明 |
| `--destructive` | `oklch(0.704 0.191 22.216)` | 删除 / 危险 |
| `--border` / `--input` | 白 10% / 15% | 分隔线 / 输入框边 |
| `--ring` | `oklch(0.556 0 0)` | 焦点环 |
| `--radius` | `0.625rem` | 圆角基准 |

规则：

1. **一屏一个强调**：实心主操作只有一颗；其余动作走描边 / 文字。
2. **彩色只有两类**：logo 与主操作（都是中性白），以及危险色。不要给图标上色。
3. **面靠明度分层**，不加投影、不加渐变；浮层例外（对话框/菜单可以有阴影）。
4. 换主题只改 `.dark` 里这十几个值，**不要动业务类名**。
5. **滚动条全隐藏**（`global.css` 的 `@layer base` 里 `scrollbar-width: none` +
   `::-webkit-scrollbar { display: none }`）：能滚，但不画那条灰槽。
   **横向滚动条一律不该出现** —— 滚动容器自己保证内容放得下，设置页那列直接
   `overflow-y-auto overflow-x-hidden`。
6. **颜色只走 token**：业务代码里不写 `bg-white/6`、`bg-black/25` 这类字面量，
   浅色面板用 `bg-muted`、更弱的用 `bg-muted/60`，分隔用 `bg-foreground/8`。
   2026-11-21 把 24 处这种写法换成了 token（像素比对：设置页 / 歌曲请求页 0 差异，
   统计页 0.05% 差异）—— 换成亮色主题时它们才跟着变。
   唯一保留的黑/白：**三处遮罩**（抽屉 70%、播放队列 35%、确认框 70%）
   和**盖在封面图上的白字/白控件**（封面字、歌词页进度条、封面上的刷新钮）。

## 2. 字体与字阶

- 界面字体：**Geist Variable**（`@fontsource-variable/geist`，随包分发，不连 CDN）。
  中文回落到 PingFang SC / 微软雅黑 —— Geist 没有 CJK 字形。
- 字体只由 `@theme` 的 `--font-sans` 一行决定；界面里不写 `font-family`。
- 字阶（`--text-*`，每档带行高）：

| 档 | 字号 / 行高 | 用在哪 |
|---|---|---|
| `micro` | 11 / 16 | 宽字距拉丁小标（少用） |
| `cap` | 12 / 16 | 表头、徽标、次要说明 |
| `note` | 13 / 18 | 小号正文、提示 |
| `nav` | 14 / 20 | 导航、列表正文（默认档） |
| `lead` | 16 / 24 | 小标题、强调 |
| `section` | 18 / 28 | 分区标题 |
| `display` / `brand` / `glyph` | 24 / 28 / 76 | 占位字形、登录品牌字、大 ♪ |

原则：一个屏幕里真正做视觉工作的**不超过三档**；正文最小 13px（note），
弱文字靠颜色不靠字号。

## 3. 间距与圆角

- 间距基底 `--spacing: 0.25rem`（4px），和 shadcn / Tailwind v4 默认完全一致
  （`@theme` 里**没有改过**这一行）。
- **允许的档位 = 2px 的整数倍**，实际常用：
  `0.5`=2 · `1`=4 · `1.5`=6 · `2`=8 · `2.5`=10 · `3`=12 · `4`=16 · `5`=20 · `6`=24 · `8`=32。
  这不是我们发明的：shadcn 源码里 `gap-2` 出现 13 次、`px-2.5` 9 次、`gap-1` 8 次、
  `px-2` 7 次、`p-2` 6 次、`gap-3` 6 次、`gap-1.5` 5 次、`py-0.5` 4 次。
- **不要写 `gap-[18px]` 这种硬编码**：1px 用 `py-px`、2px 用 `gap-0.5`。
  仍然保留的例外只有两类：登录页的装饰性坐标（`top-[38px]` / `left-[40px]`）和
  播放器浮层的位置微调 —— 它们是「摆在哪」不是「间距」。
- 圆角由 `--radius: 0.625rem` 派生：`rounded-sm` 6、`rounded-md` 8、
  `rounded-lg` 10、`rounded-xl` 14。`rounded-full` 只给胶囊、开关、头像。
- 面板内分隔用 `border-border` 或 `border-border/60`；不要用投影做层级。

## 4. 组件

- `src/components/ui/*`：**shadcn 源码**（`npx shadcn@latest add <name>` 生成），归我们所有，
  可以改，但改完要说明；新的基础控件先找 shadcn 有没有，别手写。
- `src/components/*`：业务组件（播放条、封面、歌单头、插件列表…），
  内部可以组合 `ui/*`，但不把业务逻辑塞进 `ui/`。
- **表单**：`Field` + `FieldLabel` + `Input` / `Textarea` / `Checkbox`。
  标签用 `htmlFor` 关联；说明用 `FieldDescription`；错误用 `FieldError`。
  不要再用裸 `<input>` 配手写 class。
- **校验**：`react-hook-form` + `zod`（`zodResolver`）。规则写成**模块级** schema，
  组件里只留 `useForm` / `register` / `handleSubmit`；空提交由 `FieldError` 说话，
  **不要**再手写「必填项没填就 disabled 提交键」那一套。
  `Field` 自带 `w-full`，放进 flex 行要包一层占位 `div`，否则旁边的按钮会被挤到下一行。
  服务端错误（`messageOf`）不走 `FieldError`，照旧单独一行。
  已迁移：登录 / 新建歌单 / 加库根。
- **按钮**：`Button` 只是语义映射层 —— primary→default、secondary→outline、ghost→ghost、
  danger→destructive，尺寸直接映射组件库的 sm / default / icon。高度、圆角、hover、
  焦点环都由 `ui/button` 决定，调用处不要再写 h-9 / rounded-full 之类的样式。
- **原生 `<button>` 只留给三类**：可点的行 / 卡片 / 标签页（`role="tab"`）、分段与筛选胶囊、
  播放器传输键（上一首 / 播放 / 下一首这类 40px 圆钮）。除此之外一律 `Button`。
- **图标按钮的提示**：用原生 `title`，**业务代码不用 Tooltip**。全站 127 处 `title`，
  给其中十来个套 Tooltip 只会让同一件事有两种写法；触屏上悬浮提示本来也不出现。
  （`ui/tooltip.tsx` 只是 `ui/sidebar.tsx` 的内部依赖，别在页面里直接 import。）
- **标签页**：`ui/tabs`（Base UI Tabs）—— 页内主视图切换用 `variant="line"`（下划线），
  窄屏的小分栏用默认胶囊样式。不再手写 `role="tablist"` + 边框。
- **图标**：一律 `lucide-react`，`src/` 里**零内联 `<svg>`**。尺寸用 Tailwind 的 `size-*`
  （`size-3.5` 14 / `size-4` 16 / `size-4.5` 18 / `size-5` 20 / `size-6` 24 / `size-7` 28），
  不再有 `ico-*` 与 `--icon-*` 令牌。按钮里的图标不写尺寸，由 `ui/button` 统一成 16px。
- **描边与实心的分工**（2026-11-21 两轮反馈的结果）：
  · **实心**：传输键 —— 上一首 / 播放 / 暂停 / 下一首，以及所有「play 三角」形状的动作
    （播放全部、开始扫描、开始刮削、列表行的播放指示）。描边的三角在深色底上发虚，
    用户原话「空心的太奇怪了」。
  · ⚠️ 这几个**不用 lucide**：`src/components/transport-icons.tsx` 里的 16 格手绘实心图形
    （`PlayGlyph` / `PauseGlyph` / `PrevGlyph` / `NextGlyph`）。lucide 的 `SkipBack` 是
    描边 + 填充都画，打开 `fill-current` 后三角形多出一圈描边，20px 下像「空心粗边三角」，
    用户第二次反馈「和其它 icon 不配」。调用处只传尺寸，**不要再加 `fill-current`**。
  · **描边**：音量、队列、播放模式、工具栏一切。这些图形本来就是线，填实反而糊。
  · 特例：**品牌 logo 的音符**是实心，**收藏红心**只在选中时填实（那是有状态的勾选）。
- **播放模式与队列别撞脸**：顺序 `AlignJustify`（三条等长线）/ 随机 `Shuffle` / 列表循环 `Repeat` /
  单曲 `Repeat1`，队列固定 `ListMusic`（线 + 音符）。以前「顺序」也是 `ListMusic`，
  跟队列入口长得一模一样，用户 2026-11-21 截图指出「不成套」。
- **开关**：`Toggle` 只保留受控 props，外观直接用 `ui/switch`（32×18），
  不再自定义轨道尺寸与配色。
- **对话框 / 菜单**：`Dialog` 用 Base UI Dialog（焦点陷阱、Esc、回到触发器），
  `useConfirm` 用 AlertDialog，`MenuButton` 用 Base UI Menu（碰撞翻转、方向键）。
  三者的对外 props 与调用处都没变。
- **动效**：只保留 6 个 `@keyframes`，都是产品自己的动作，**不换 shadcn 的入场类**：
  `overlay-in/out`（对话框/菜单遮罩）、`panel-in`（播放队列抽屉）、
  `bar-in`（播放条升起）、`mr-rotate`（封面转盘）、`mr-indeterminate`（进度条不确定态）。
- **换页不做淡入**（2026-11-21 删掉 `.anim-page`）：整页 opacity 0→1 就是用户说的
  「点一下闪一下」。浮层才需要过渡（它有进出场动画），路由切换直接切。
- **空状态**：必须有下一步动作；**骨架**：载入时先占住版式，不塌陷。
- **加载态只看 `initialLoading`**（`useAsync` / `usePagedList` 都提供），**不要用 `loading`**：
  换筛选条件时 `loading` 会变 true，用它就会把已经显示出来的列表换成一屏骨架。
  `usePagedList` 另外按「路由 + 入参」记忆上一份内容（最多 8 条），
  从详情页 / 设置页返回时第一帧就能画出来。
- **提示**：`toast` 一条一个动作结果；错误要写原因，不只写「失败」。
- **系统媒体面板**：`lib/player.tsx` 的 `useMediaSession` 接了 `navigator.mediaSession` ——
  标题 / 歌手 / 专辑 / 封面、播放状态、上一首 / 下一首 / 进度。不接的话 macOS 控制中心
  显示的是**网页标题**加 Chrome 图标。回调放 ref 里，别让 `positionMs` 把 handler 每秒重装四次。

## 5. 布局

- 外壳 `shell.tsx`：用 shadcn `ui/sidebar`（`collapsible="icon"`）。
  `--sidebar-width` 覆盖成 `clamp(200px,15vw,300px)`、`--sidebar-width-icon: 64px`；
  视口 < 1180 自动进图标导轨（`open` 受控，不写 cookie、不给手动收起钮），
  < 900 由 Sidebar 自己换成 Sheet（汉堡在顶栏，点导航即关）。
  内容区铺满，不设最大宽度、不居中。播放条靠 `[data-slot="sidebar-gap"]` 的宽度让位。
- ⚠️ `.anim-page` 的动画**不能带 fill-mode**：带 fill 的 opacity 动画会永久创建
  stacking context，把页面里的 `fixed z-50` 全屏浮层压到侧栏（`fixed z-10`）下面。
- 设置页：左栏分节（宽度 196px）+ 内容区；< 700px 左栏折成 2 列网格，
  不要再做横向滚动的分节条。
- 全屏层（设置 / 播放 / 标签编辑）与主界面**共用 `bg-background`**，
  不要自己写一个更暗的底色，否则看起来像「盖上来的一块黑板」。
- 面板：`Panel`（一节）+ `PanelRow`（一行）+ `PanelState`（读取中/读不到/空）。
  行高 44–48px，行内左对齐、右侧放动作。

## 6. 交互与可访问性

- 焦点环统一 `--ring`；鼠标点击不出环，键盘 Tab 出环（`focus-visible`）。
- Esc 只关最上层：对话框打开时，全屏页不响应 Esc。
- 所有可点元素有 hover 与 active；禁用态保留可读性（不要 30% 透明度）。
- 动效只用 opacity / transform，120–200ms；`prefers-reduced-motion` 下保留内容、去掉位移。

## 7. 禁止

- 写 hex / oklch 颜色字面量；写 `ink-*` / `surface` / `line-weak` 旧类名。
- 自造第四档灰、自造圆角、自造字号。
- 渐变背景、发光、玻璃拟态、彩色图标底。
- 一个屏幕里两颗实心主按钮。
- 在 `ui/` 之外再手写一套按钮/输入框/对话框。

## 8. 改动流程

1. 换主题色 → 只改 `global.css` 的 `.dark`；
2. 换字体 → 只改 `--font-sans`（并确认中文回落）；
3. 换圆角 → 只改 `--radius`；
4. 新控件 → 先 `npx shadcn@latest add <name>`，再按业务需要薄封装；
5. 提交前：`npx tsc --noEmit` + `pnpm build` + 1440/390 两档截图。

## 9. 有意保留手写的部分

shadcn 没有对应物、或换过去只会增加依赖的，继续自己实现；改它们前先看这里。
（`toast` / `empty-state` / `format-badge` / `job-progress` / `skeleton` 已在 2026-11-20 换成 shadcn 版本。）

| 组件 | 为什么保留 |
|---|---|
| `stat.tsx` / `panel.tsx` / `page-header.tsx` | 版式语言本身，shadcn 没有对应组件 |

除此之外，**新控件一律先 `npx shadcn@latest add`，不要手写第二套**。
