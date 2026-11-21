import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Button } from '@/components/button.tsx';

/**
 * 设置类页面的四块积木：`Panel`（一节）、`PanelRow`（节里的一行）、
 * `PanelState`（读取中 / 读不到 / 空）、`Tag`（小徽标）。
 *
 * ## 分隔线（2026-11-20）
 *
 * 用户觉得「卡 + 底色」始终怪，改成节与节之间一条细线：无圆角、无卡底色、无外框；
 * 标题和内容直接落在页面上。2026-11-06 的卡片方案只保留在 git 历史里。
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
 * 同一轮把版式对齐到 `docs/design.md` §2 字阶的三档：行长标题 16 / 说明 13 /
 * 元信息 12。说明原来用 14 号、颜色 ink-4 —— 那是元信息的颜色，读整句太费劲。
 */
export function Panel({
  title,
  hint,
  actions,
  children,
}: {
  /**
   * 分节标题。**只有一节的分节页不要传** —— 会和页面标题重复。
   * 允许传节点，是为了能在标题右边挂一条计数（用户管理那种「账号 · 共 2 个」）。
   */
  title?: ReactNode;
  /** 分节标题下面的一句说明（可选）。 */
  hint?: ReactNode;
  /** 标题行右侧（计数、主操作按钮）。没有 `title` 时它就是一条右对齐的工具条。 */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const bar = title !== undefined || actions !== undefined;
  return (
    // 2026-11-20：用户希望设置页从「带底色的卡片」换成「分割线」——
    // 去掉圆角、描边和底色，只保留节与节之间的线；版式不动。
    <section className="border-t border-border/70 py-6 first:border-t-0 first:pt-0 last:pb-0">
      {bar && (
        <div className="mb-2 flex items-center gap-3">
          {title !== undefined && <h2 className="text-base font-medium text-foreground">{title}</h2>}
          <span className="flex-1" />
          {actions}
        </div>
      )}
      {hint && <p className="mb-2 text-sm leading-5 text-muted-foreground">{hint}</p>}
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
        'flex flex-wrap items-center gap-x-6 gap-y-2.5 py-3.5',
        onClick ? 'cursor-pointer' : '',
      ].join(' ')}
    >
      {/* 标题块给一个最小宽度：窄屏时右边的控件宁可整体换到下一行，
          也不要把它挤成一字一行（520px 下「定时扫描」被挤成竖排过）。 */}
      <div className="min-w-[8rem] flex-1">
        <span className="block text-base text-foreground">{label}</span>
        {hint && <span className="mt-0.5 block text-sm leading-5 text-muted-foreground">{hint}</span>}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2">{children}</div>
    </div>
  );
}

/**
 * 分节里「没有正文」的三种情况：读取中 / 读取失败 / 真的空。
 *
 * 收成一处是因为以前每节各写一遍 `py-8 text-center text-sm text-foreground/40`，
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
        'py-10 text-center text-sm',
        tone === 'bad' ? 'text-primary' : 'text-foreground/40',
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
  // 2026-11-16 起统一走 Button（secondary）。保留这个导出名只因为调用点多，
  // 它已经不是一套独立样式了。
  return (
    <Button variant="secondary" size="sm" className={className} {...rest}>
      {children}
    </Button>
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
    <div className="flex items-center gap-4 border-b border-border/60 pt-4 pb-2.5 text-sm text-muted-foreground">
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
        'flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border/60 py-2.5 last:border-b-0',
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
    <p className="mb-4 rounded-md bg-destructive/12 px-4 py-2.5 text-sm text-destructive">{children}</p>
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
      ? 'bg-foreground/8 text-foreground/70'
      : tone === 'accent'
        ? 'bg-destructive/12 text-destructive'
        : 'bg-foreground/6 text-muted-foreground';
  return <span className={'shrink-0 rounded-full px-2 py-[3px] text-xs ' + cls}>{children}</span>;
}
