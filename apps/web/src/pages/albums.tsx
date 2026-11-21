import { Link } from 'react-router';
import type { AlbumSummary } from '@music-robot/core';
import { EmptyState } from '@/components/empty-state.tsx';
import { Page } from '@/components/page.tsx';
import { PageHeader } from '@/components/page-header.tsx';
import { GridSkeleton } from '@/components/skeleton.tsx';
import Cover from '@/components/cover.tsx';
import { api } from '@/lib/client.ts';
import { ErrorNote } from '@/lib/use-async.tsx';
import { LoadMore, usePagedList } from '@/lib/use-paged.tsx';

/**
 * 专辑索引（网格模板）。
 *
 * 卡片从 132px 提到 **160px**（大屏按 auto-fill 继续长）—— 以前 132 的封面在
 * 1440 宽的屏幕上又小又稀，看起来像缩略图加载错了。缺封面时用渐变块而不是灰块，
 * 颜色由专辑名派生，所以同一张专辑每次都是同一个色。
 */
const PAGE_SIZE = 60;

export default function AlbumsPage() {
  // 分页 + 滚动到底继续加载（2026-11-06）。以前一次要 200 张，第 201 张就永远看不见。
  const list = usePagedList<AlbumSummary>(
    (page) => api.albums.list({ page_size: PAGE_SIZE, page }),
    [],
  );
  const { items, total, initialLoading, loadingMore, error, hasMore, loadMore } = list;

  return (
    <Page>
      <PageHeader
        title="专辑"
        subtitle={error ? '读取失败' : initialLoading ? '读取中…' : `共 ${total} 张`}
      />

      {error ? (
        <ErrorNote message={error} />
      ) : initialLoading ? (
        <GridSkeleton count={12} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<span className="text-3xl">♪</span>}
          title="还没有专辑"
          hint="专辑是扫描时按标签里的专辑名自动建的。先扫描一次曲库。"
          action={{ label: '去设置', to: '/settings' }}
        />
      ) : (
        <>
        <div className="grid gap-x-4 gap-y-6 [grid-template-columns:repeat(auto-fill,minmax(144px,1fr))]">
          {items.map((a) => (
            <Link key={a.id} to={`/albums/${a.id}`} className="group min-w-0 rounded-lg">
              <Cover
                // 没有封面行时给一个假 id：Cover 会 404 后走占位，颜色由 id 派生，
                // 所以每张专辑仍有自己的渐变色块，而不是一片同样的灰。
                id={a.cover_song_id ?? a.id * 31}
                className="aspect-square w-full"
                rounded="rounded-lg"
                glyphClass="text-3xl"
                label={a.name}
              />
              <div className="mt-2.5 overflow-hidden text-sm font-medium text-ellipsis whitespace-nowrap group-hover:text-foreground">
                {a.name}
              </div>
              <div className="overflow-hidden text-xs leading-5 text-ellipsis whitespace-nowrap text-muted-foreground">
                {a.album_artist ?? '未知歌手'}
                {a.year ? ` · ${a.year}` : ''}
              </div>
            </Link>
          ))}
        </div>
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
