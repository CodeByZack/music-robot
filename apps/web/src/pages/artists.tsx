import { Link } from 'react-router';
import type { ArtistRow } from '@music-robot/core';
import { EmptyState } from '@/components/empty-state.tsx';
import { Page } from '@/components/page.tsx';
import { PageHeader } from '@/components/page-header.tsx';
import { ListSkeleton } from '@/components/skeleton.tsx';
import { api } from '@/lib/client.ts';
import { ErrorNote } from '@/lib/use-async.tsx';
import { LoadMore, usePagedList } from '@/lib/use-paged.tsx';
import { isDirtyArtist } from '@/components/song-table.tsx';

/**
 * 歌手索引。
 *
 * **列表而不是网格**：歌手没有头像（库里没这个数据），网格里全是灰块或裁圆的封面，
 * 辨识度还不如一行行读名字。列表还能顺手把「专辑数 / 歌曲数」放在右边对齐。
 *
 * 「脏标签」徽标保留 —— 它是给管理员看的（这个歌手名里有下载站水印），
 * 点进去能改。
 */
const PAGE_SIZE = 60;

export default function ArtistsPage() {
  const list = usePagedList<ArtistRow>(
    (page) => api.artists.list({ page_size: PAGE_SIZE, page }),
    [],
  );
  const { items, total, loading, loadingMore, error, hasMore, loadMore } = list;

  return (
    <Page>
      <PageHeader
        title="歌手"
        subtitle={error ? '读取失败' : loading ? '读取中…' : `共 ${total} 位`}
      />

      {error ? (
        <ErrorNote message={error} />
      ) : loading ? (
        <ListSkeleton rows={10} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<span className="text-3xl">♪</span>}
          title="还没有歌手"
          hint="歌手是从标签里的「歌手」列自动汇总的。先扫描一次曲库。"
          action={{ label: '去设置', to: '/settings' }}
        />
      ) : (
        <>
        <ul className="mt-1">
          {items.map((a) => (
            <li key={a.name}>
              <Link
                to={`/artists/${encodeURIComponent(a.name)}`}
                className="group flex items-center gap-4 border-b border-line-weak px-2 py-3 transition-colors hover:bg-surface-hover"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-surface text-note text-ink-3">
                  {a.name.trim().charAt(0)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-nav font-medium group-hover:text-ink">
                    {a.name}
                  </span>
                  {isDirtyArtist(a.name) && (
                    <span className="mt-0.5 inline-flex h-4 items-center rounded-xs bg-accent-soft px-1.5 text-micro tracking-[.04em] text-accent">
                      脏标签
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-right text-cap text-ink-4 tabular-nums">
                  {a.album_count} 张专辑 · {a.song_count} 首
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <LoadMore
          hasMore={hasMore}
          loading={loadingMore}
          remaining={total - items.length}
          onLoad={loadMore}
        />
        </>
      )}
    </Page>
  );
}
