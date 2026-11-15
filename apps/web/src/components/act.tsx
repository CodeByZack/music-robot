import type { ReactNode } from 'react';

/**
 * 小动作按钮。放在行右侧，必须轻 —— 胶囊 + 12px 字，别用实心大按钮抢视线。
 *
 * 以前定义在 requests-section 里，确认页和编辑表单也要用 → 提到公共组件。
 */
export function Act({
  children,
  onClick,
  disabled,
  danger,
  primary,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** 主操作（一行里只该有一颗）：浅橙底。 */
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={[
        'shrink-0 rounded-full px-3.5 py-1.5 text-cap transition-colors disabled:opacity-40',
        primary
          ? 'bg-accent-soft font-medium text-accent hover:brightness-125'
          : danger
            ? 'text-accent hover:bg-accent-soft'
            : 'text-ink-3 hover:bg-surface-hover hover:text-ink',
      ].join(' ')}
    >
      {children}
    </button>
  );
}