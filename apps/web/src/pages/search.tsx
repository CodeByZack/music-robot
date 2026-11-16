import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import type { Song } from '@music-robot/core';

const PAGE_SIZE = 50;
/** 没关键词时不发请求，但也得给 hook 一个「空的一页」。 */
const EMPTY = { items: [], page: 1, page_size: PAGE_SIZE, total: 0, total_pages: 0 };
import { EmptyState } from '@/components/empty-state.tsx';
import { Page } from '@/components/page.tsx';
import { PageHeader } from '@/components/page-header.tsx';
import { ListSkeleton } from '@/components/skeleton.tsx';
import { RequestSongDialog } from '@/components/request-dialog.tsx';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
import { ErrorNote } from '@/lib/use-async.tsx';
import { LoadMore, usePagedList } from '@/lib/use-paged.tsx';

/**
 * 全局搜索页。入口是**顶栏那个搜索胶囊**（回车跳这里）。
 *
 * 走的是后端 `/api/search`，不是拿当前列表做本地过滤 —— 搜的是整个曲库。
 * 搜不到时给「请求这首歌」：用户的需求正是在「搜了、没有」这一刻产生的。
 */
export default function SearchPage() {
  const [params] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const [density] = useDensity();
  // 分页 + 滚到底继续加载：搜索结果动辄几百条，一次 200 条会把「共 N 首」变成谎话
  const list = usePagedList<Song>(
    (page) => (q ? api.search(q, { page_size: PAGE_SIZE, page }) : Promise.resolve(EMPTY)),
    [q],
  );
  const { items, total, loading, loadingMore, error, hasMore, loadMore } = list;

  return (
    <Page>
      <PageHeader
        title="搜索"
        subtitle={
          !q
            ? '在顶栏的搜索框里输入关键词'
            : loading
              ? '搜索中…'
              : error
                ? '搜索失败'
                : `“${q}” · ${total} 首`
        }
      />

      {error ? (
        <ErrorNote message={error} />
      ) : loading ? (
        <ListSkeleton rows={6} />
      ) : !q ? (
        <EmptyState
          title="搜点什么"
          hint="歌名、歌手、专辑名都能搜。也可以直接按 ⌘K（Ctrl+K）跳到顶栏搜索框。"
        />
      ) : items.length === 0 ? (
        <NoMatch keyword={q} />
      ) : (
        <>
          <SongTable songs={items} density={density} />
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

/** 搜不到时的去向：请求这首歌（弹窗，预填搜索词），或去点歌请求看进度。 */
function NoMatch({ keyword }: { keyword: string }) {
  const [composing, setComposing] = useState(false);

  return (
    <div className="py-14 text-center">
      <p className="text-nav text-ink-2">没有找到匹配的歌曲。</p>
      <p className="mt-1.5 text-cap text-ink-4">库里没有的话，可以让管理员留意一下。</p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => setComposing(true)}
          className="h-9 rounded-full bg-accent-strong px-4 text-nav font-medium text-canvas transition-colors hover:brightness-95"
        >
          请求这首歌
        </button>
        <Link
          to="/settings"
          className="h-9 rounded-full px-4 text-nav leading-9 text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
        >
          查看我的点歌
        </Link>
      </div>
      {composing && (
        <RequestSongDialog initialTitle={keyword} onClose={() => setComposing(false)} />
      )}
    </div>
  );
}
