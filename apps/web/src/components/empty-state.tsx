import { Link } from 'react-router';
import type { ReactNode } from 'react';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty.tsx';
import { Button } from '@/components/ui/button.tsx';

/**
 * 空状态（shadcn Empty）。
 *
 * 原则：**必须有下一步**。「这里还没有歌。」是抱怨；
 * 「这里还没有歌 —— 去设置里加一个曲库根」才是产品。
 *
 * `action` 两种：给 `to` 走链接，给 `onClick` 走按钮。
 */
export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon?: ReactNode;
  title: string;
  hint?: ReactNode;
  action?: { label: string; to?: string; onClick?: () => void };
}) {
  return (
    <Empty className="gap-3 border-0 px-6 py-16">
      {icon && <EmptyMedia className="text-foreground/40 opacity-70">{icon}</EmptyMedia>}
      <EmptyHeader className="gap-1.5">
        <EmptyTitle className="text-sm font-medium text-foreground/70">{title}</EmptyTitle>
        {hint && (
          <EmptyDescription className="max-w-[360px] text-xs leading-5 text-foreground/40">
            {hint}
          </EmptyDescription>
        )}
      </EmptyHeader>
      {action && (
        <EmptyContent className="mt-1 flex-none">
          {action.to ? (
            <Button variant="secondary" render={<Link to={action.to} />}>
              {action.label}
            </Button>
          ) : (
            <Button variant="secondary" onClick={action.onClick}>
              {action.label}
            </Button>
          )}
        </EmptyContent>
      )}
    </Empty>
  );
}
