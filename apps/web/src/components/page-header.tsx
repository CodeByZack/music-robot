import { Link } from 'react-router';
import type { ReactNode } from 'react';

/**
 * 页头三件套：标题 / 副标题 / 右侧操作。
 *
 * 以前六个页面各写一遍 \`<h1 className="text-2xl">\` + 一行灰字，字号和间距都靠手抄。
 * 现在只有这一处定义：标题 30px、副标题 14px、操作区右对齐 —— 所有页面看起来才是同一个产品。
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  back,
}: {
  title: ReactNode;
  /** 一行灰字。数据没到之前可以写「读取中…」，别留空。 */
  subtitle?: ReactNode;
  /** 右侧操作（按钮 / 分段控件）。 */
  actions?: ReactNode;
  /** 返回上一级：详情页用。 */
  back?: { to: string; label: string };
}) {
  return (
    <div className="pt-4 pb-5">
      {back && (
        <Link
          to={back.to}
          className="mb-2.5 inline-flex items-center gap-1 text-nav text-ink-3 transition-colors hover:text-ink"
        >
          <svg className="ico-xs" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
            <path d="M10 3.5 5 8l5 4.5" />
          </svg>
          {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-2xl leading-8 font-semibold tracking-[-.2px] max-[640px]:text-xl">
            {title}
          </h1>
          {subtitle && <div className="mt-1 text-nav text-ink-3">{subtitle}</div>}
        </div>
        <span className="flex-1" />
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

/** 区块标题（首页横滚区、设置里的子分组）。比页头小一号，不跟页面标题抢。 */
export function SectionHeader({ title, action }: { title: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-3 flex items-baseline gap-3">
      <h2 className="text-section leading-7 font-medium">{title}</h2>
      <span className="flex-1" />
      {action}
    </div>
  );
}
