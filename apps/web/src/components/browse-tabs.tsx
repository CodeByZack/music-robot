import { Link } from 'react-router';
import type { ReactNode } from 'react';

/**
 * 浏览三个维度的切换条（歌曲 / 专辑 / 艺人）。
 *
 * 参考图里它们是**同一页的 tab**，而不是侧栏的三个入口。我们保留独立路由
 * （`/library` `/albums` `/artists`，深链和刷新都还能用），但把切换条画成 tab 的样子 ——
 * 三个页面顶上都有它，切过去时视觉上像同一个页面的三个视图。
 *
 * 为什么用下划线而不是药丸：药丸在深色底上要再加一层底色，整页的「块」会变多；
 * 下划线只是一条 2px 的线，安静得多，也更像「视图切换」而不是「按钮」。
 */
export function BrowseTabs({
  active,
  actions,
}: {
  active: 'songs' | 'albums' | 'artists';
  /** 右侧（排序 / 密度 / 筛选）：与 tab 同一行，参考图就是这么排的。 */
  actions?: ReactNode;
}) {
  const tabs = [
    { id: 'songs', label: '歌曲', to: '/library' },
    { id: 'albums', label: '专辑', to: '/albums' },
    { id: 'artists', label: '艺人', to: '/artists' },
  ] as const;

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-line-weak">
      <nav className="flex items-center gap-1">
        {tabs.map((t) => {
          const on = t.id === active;
          return (
            <Link
              key={t.id}
              to={t.to}
              className={[
                'relative -mb-px px-2 py-2.5 text-nav transition-colors',
                on
                  ? 'border-b-2 border-accent font-medium text-ink'
                  : 'border-b-2 border-transparent text-ink-3 hover:text-ink',
              ].join(' ')}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>
      <span className="flex-1" />
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2 py-1.5">{actions}</div>}
    </div>
  );
}
