import type { ReactNode } from 'react';

/**
 * 设置类页面的四块积木：`Panel`（一节）、`PanelRow`（节里的一行）、
 * `PanelState`（读取中 / 读不到 / 空）、`Tag`（小徽标）。
 *
 * ## 2026-11-05 改成「平铺」而不是「卡片」
 *
 * 参考的样式是：**没有卡片底色**，一节就是一个标题 + 若干行，行与行之间一条极淡的
 * 分隔线，节与节之间空出明显的一段。以前每节是一个 `bg-white/[.04]` 的圆角块，
 * 一页里叠三四个盒子，边界和「行」争注意力 —— 而且和页面底色只差 4%，看着反而脏。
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
  /** 节标题。**只有一块面板的页面不要传** —— 会和页面标题重复。 */
  title?: string;
  /** 节标题下面的一句说明（可选）。 */
  hint?: ReactNode;
  /** 标题行右侧（计数、主操作按钮）。没有 `title` 时它就是一条右对齐的工具条。 */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const bar = title !== undefined || actions !== undefined;
  return (
    <section className="mb-9 last:mb-0">
      {bar && (
        <div className="mb-2.5 flex items-center gap-3">
          {title !== undefined && <h2 className="text-section font-semibold text-ink">{title}</h2>}
          <span className="flex-1" />
          {actions}
        </div>
      )}
      {hint && <p className="mb-3 text-note leading-5 text-ink-3">{hint}</p>}
      <div className="border-t border-line-weak">{children}</div>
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
