import type { ReactNode } from 'react';
import { Button } from '@/components/button.tsx';

/**
 * 行内小动作（列表行右侧的「获取 / 编辑 / 不要」）。
 *
 * 2026-11-16：从自绘胶囊改成 Button 的 sm 档 —— 全站按钮只有一个实现，
 * 圆角也从 rounded-full 收到 rounded-md（用户：「纯圆角的太不合适了」）。
 */
export function Act({
  children,
  onClick,
  disabled,
  danger,
  primary,
  secondary,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** 主操作（一行里只该有一颗） */
  primary?: boolean;
  /** 次要强调：描边，不是实底。列表里重复出现的主操作该用它 */
  secondary?: boolean;
}) {
  const variant = danger ? 'danger' : primary ? 'primary' : secondary ? 'secondary' : 'ghost';
  return (
    <Button size="sm" variant={variant} onClick={onClick} disabled={disabled}>
      {children}
    </Button>
  );
}
