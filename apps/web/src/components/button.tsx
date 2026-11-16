import type { ButtonHTMLAttributes, ReactNode } from 'react';

/**
 * 全站唯一的按钮。**四种变体 × 三档尺寸**，圆角统一 rounded-md。
 *
 * 为什么收口：之前设置页里同时存在胶囊主按钮、圆形 +、描边 PanelButton、纯文字按钮、
 * 行内 Act 胶囊 —— 同一个语义（新建 / 确认）在不同页长得不一样，而且胶囊在工具型界面里
 * 显得圆钝（用户 2026-11-16 的原话：「纯圆角的太不合适了」）。
 *
 * 规矩：
 *   primary   —— 一屏只有一颗，实心白底深字
 *   secondary —— 描边，卡片级次操作（原来的 PanelButton）
 *   ghost     —— 无边框，导航性动作（返回 / 取消 / 全部）
 *   danger    —— 破坏性动作，只换文字色，不换形状
 *
 * 圆角只用 rounded-md（6px）。**胶囊（rounded-full）留给 chip / 开关 / 头像**，
 * 不再用于普通按钮。
 */
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'icon' | 'icon-sm';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent-strong text-canvas font-medium hover:brightness-95',
  secondary: 'border border-line text-ink-2 hover:bg-surface-hover hover:text-ink',
  ghost: 'text-ink-3 hover:bg-surface-hover hover:text-ink',
  danger: 'text-danger hover:bg-danger/10',
};

const SIZES: Record<Size, string> = {
  sm: 'h-8 px-3 text-cap',
  md: 'h-9 px-3.5 text-note',
  icon: 'size-9 p-0',
  'icon-sm': 'size-8 p-0',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      {...rest}
      className={[
        'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-40',
        VARIANTS[variant],
        SIZES[size],
        className,
      ].join(' ')}
    >
      {children}
    </button>
  );
}
