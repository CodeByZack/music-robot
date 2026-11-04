import { Link } from 'react-router';
import type { ReactNode } from 'react';

/**
 * 空状态。
 *
 * 原则：**必须有下一步**。「这里还没有歌。」是抱怨；
 * 「这里还没有歌 —— 去设置里加一个曲库根」才是产品（用户 2026-10-22 提过这一点）。
 *
 * \`action\` 两种：给 \`to\` 走链接，给 \`onClick\` 走按钮。
 */
export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  /** 一个图标节点（16~32px）。不给就只显示文字。 */
  icon?: ReactNode;
  title: string;
  hint?: ReactNode;
  action?: { label: string; to?: string; onClick?: () => void };
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      {icon && <div className="text-ink-4 opacity-70">{icon}</div>}
      <p className="text-nav font-medium text-ink-2">{title}</p>
      {hint && <p className="max-w-[360px] text-cap leading-5 text-ink-4">{hint}</p>}
      {action &&
        (action.to ? (
          <Link
            to={action.to}
            className="mt-1 h-9 rounded-full bg-surface px-4 text-nav leading-9 text-ink transition-colors hover:bg-surface-hover"
          >
            {action.label}
          </Link>
        ) : (
          <button
            type="button"
            onClick={action.onClick}
            className="mt-1 h-9 rounded-full bg-surface px-4 text-nav text-ink transition-colors hover:bg-surface-hover"
          >
            {action.label}
          </button>
        ))}
    </div>
  );
}
