import type { ButtonHTMLAttributes, ReactNode } from 'react';

/**
 * 设置类页面的四块积木：`Panel`（一节）、`PanelRow`（节里的一行）、
 * `PanelState`（读取中 / 读不到 / 空）、`Tag`（小徽标）。
 *
 * ## 卡片（2026-11-06 定稿）
 *
 * 用户给了张参考图，要的是「一节一张卡」：圆角 + 极淡底色 + 极淡描边，卡里是标题
 * 和若干行，行与行之间一条更淡的分隔线；节与节之间用卡片本身的边界分开。
 *
 * 中途试过一阵**平铺**（没有卡底色，只有标题 + 分隔线），也试过 `bg-white/[.035]`
 * 这种半透明白 —— 后者在半透明叠渐变底上会「忽明忽暗」：同一张卡的上半截比背景亮、
 * 下半截比背景暗（页面底色是 #24242a → #121214 的竖渐变），用户直接说「卡片颜色超级奇怪」。
 *
 * 现在用**实底** `bg-panel`（#1a1a1f）+ `border-line-weak`，并且设置页的整体底色
 * 也从渐变换成平涂 `bg-canvas`（#121214）：同一页里所有卡片的对比度因此完全一致。
 *
 * 行的版式：**左标题（+说明），右控件，控件右对齐**。说明放在标题下面一行小字，
 * 不放在右侧列 —— 右侧列留给控件，宽度才稳定。
 *
 * ## 2026-11-05 晚：单节页面不再重复标题
 *
 * 「点歌请求 / 问题标记 / 用户管理 / 统计」这四节都只有一块面板，而面板标题和页面
 * 标题一字不差（旧版设置页上就出现过两次「播放统计」叠在一起）。所以 `title`
 * 改成可选：不传就只渲染工具条（`actions`），内容直接贴在页面标题下面。
 *
 * 同一轮把版式对齐到 `docs/design.md` §14 的三档：行长标题 16 / 说明 13 /
 * 元信息 12。说明原来用 14 号、颜色 ink-4 —— 那是元信息的颜色，读整句太费劲。
 */
export function Panel({
  title,
  hint,
  actions,
  children,
}: {
  /** 卡片标题。**只有一块卡片的页面不要传** —— 会和页面标题重复。 */
  title?: string;
  /** 卡片标题下面的一句说明（可选）。 */
  hint?: ReactNode;
  /** 标题行右侧（计数、主操作按钮）。没有 `title` 时它就是一条右对齐的工具条。 */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const bar = title !== undefined || actions !== undefined;
  return (
    <section className="mb-4 last:mb-0 rounded-xl border border-line-weak bg-panel px-5 py-4">
      {bar && (
        <div className="mb-2 flex items-center gap-3">
          {title !== undefined && <h2 className="text-lead font-medium text-ink">{title}</h2>}
          <span className="flex-1" />
          {actions}
        </div>
      )}
      {hint && <p className="mb-2 text-note leading-5 text-ink-3">{hint}</p>}
      {children}
    </section>
  );
}

/**
 * 一行设置：左标题（+ 说明），右控件。
 *
 * 控件**右对齐且宽度稳定**（调用处给固定宽度，比如 `w-[360px]`）——
 * 参考图里那几个下拉框就是同一个宽度、同一条右边界，扫一眼就能比较。
 */
export function PanelRow({
  label,
  hint,
  onClick,
  children,
}: {
  label: ReactNode;
  /** 标题下面那行小字。**说明比标题重要**：写清这一项的后果，别只重复标题。 */
  hint?: ReactNode;
  /** 给了就整行可点（开关行用：文案也算点击区）。里面的控件自己 stopPropagation。 */
  onClick?: () => void;
  children?: ReactNode;
}) {
  return (
    <div
      onClick={onClick}
      className={[
        'flex flex-wrap items-center gap-x-6 gap-y-2.5 border-b border-line-weak py-3.5 last:border-b-0',
        onClick ? 'cursor-pointer' : '',
      ].join(' ')}
    >
      {/* 标题块给一个最小宽度：窄屏时右边的控件宁可整体换到下一行，
          也不要把它挤成一字一行（520px 下「定时扫描」被挤成竖排过）。 */}
      <div className="min-w-[8rem] flex-1">
        <span className="block text-lead text-ink">{label}</span>
        {hint && <span className="mt-0.5 block text-note leading-5 text-ink-3">{hint}</span>}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2">{children}</div>
    </div>
  );
}

/**
 * 面板里「没有正文」的三种情况：读取中 / 读取失败 / 真的空。
 *
 * 收成一处是因为以前每节各写一遍 `py-8 text-center text-nav text-ink-4`，
 * 结果同一页里三种空白的字号、上下留白、颜色都对不上，看着像没做完。
 */
export function PanelState({
  tone = 'mute',
  children,
}: {
  tone?: 'mute' | 'bad';
  children: ReactNode;
}) {
  return (
    <p
      className={[
        'py-10 text-center text-note',
        tone === 'bad' ? 'text-accent' : 'text-ink-4',
      ].join(' ')}
    >
      {children}
    </p>
  );
}

/**
 * 卡片里的按钮：**一律描边**（参考图里「浏览 / 开始扫描」就是描边款）。
 * 实心强调色只留给「点一首 / 新建用户」这类真的主操作，不在这套里。
 *
 * 抽出来是因为设置页三节里各有 2~3 颗，之前每处都抄一遍尺寸和 hover。
 */
export function PanelButton({
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={[
        'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-line px-3.5 text-note',
        'text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink',
        'disabled:cursor-not-allowed disabled:opacity-40',
        className,
      ].join(' ')}
    >
      {children}
    </button>
  );
}

/**
 * 设置页的**表格**：表头 + 行。
 *
 * 「点歌请求 / 问题标记 / 用户管理」原来是三种各写各的列表：有的左文右按钮、有的
 * 两行卡片式。现在统一成一张表：**主列 `flex-1`、次列定宽、末尾右对齐**，
 * 行高与分割线和「刮削批次」那张表同一套 —— 扫一眼就知道看哪一列。
 */
export function TableHead({ children }: { children: ReactNode }) {
  return (
    // 表头：13px（不是 12 的元信息档，用户说太小）+ 上下留白 —— 它和上面那排工具条
    // 之间必须有空气，否则读起来像工具条的一部分。
    <div className="flex items-center gap-4 border-b border-line-weak pt-4 pb-2.5 text-note text-ink-3">
      {children}
    </div>
  );
}

/** 表格的一行。行内单元格自己给宽度：主列 `min-w-0 flex-1`，次列 `w-[..] shrink-0`。 */
export function TableRow({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={[
        'flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line-weak py-2.5 last:border-b-0',
        className,
      ].join(' ')}
    >
      {children}
    </div>
  );
}

/** 页面顶部的一条错误提示（整块失败，不属于某一行）。四处本来各写一份。 */
export function PanelAlert({ children }: { children: ReactNode }) {
  return (
    <p className="mb-4 rounded-md bg-accent-soft px-4 py-2.5 text-note text-accent">{children}</p>
  );
}

/**
 * 小徽标。三档配色只表意、不做装饰：
 *   * `ok`      —— 正常 / 可用 / 已生效；
 *   * `accent`  —— 需要看一眼（读不到、目录不存在、管理员）；
 *   * `mute`    —— 中性（普通用户、已结束的状态）。
 *
 * 四处（库根 / 插件 / 用户 / 点歌状态）本来各写一份 span，连内边距都不一致。
 */
export function Tag({
  tone = 'mute',
  children,
}: {
  tone?: 'ok' | 'accent' | 'mute';
  children: ReactNode;
}) {
  const cls =
    tone === 'ok'
      ? 'bg-white/8 text-ink-2'
      : tone === 'accent'
        ? 'bg-accent-soft text-accent'
        : 'bg-white/6 text-ink-3';
  return <span className={'shrink-0 rounded-full px-2 py-[3px] text-cap ' + cls}>{children}</span>;
}
