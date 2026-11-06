import { useCallback, useEffect, useState } from 'react';
import type { Page as PageOf, Song } from '@music-robot/core';
import { EmptyState } from '@/components/empty-state.tsx';
import { Page } from '@/components/page.tsx';
import { PageHeader } from '@/components/page-header.tsx';
import { PlayAllBar } from '@/components/play-all.tsx';
import { ListSkeleton } from '@/components/skeleton.tsx';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

const PAGE_SIZE = 100;

const SORTS = [
  { value: '-added_at', label: '最近添加' },
  { value: 'title', label: '标题' },
  { value: 'artists', label: '歌手' },
] as const;

/**
 * 音乐库（全部歌曲）。
 *
 * 一页就一行操作条：**播放全部 / 随机 在左，排序 / 密度在右**，下面是纯文本表格。
 * 早先这里还有两样东西，都删了：
 *
 * 1. 顶部 **歌曲 / 专辑 / 歌手** 的 tab —— 专辑与歌手在侧栏各有一级入口，
 *    页内再来一条是同一件事的第二扇门，多一次点击还让人以为「专辑」是曲库的子集。
 * 2. 右侧 **刮削 / 格式** 两个下拉 —— 它们是给「整理曲库」的人用的，
 *    而这一页是**听歌**的地方；真要用的时候是按问题去找，不是按筛。后端参数留着。
 *
 * 表格**不显示封面**：库里不少歌没有内嵌封面，一排渐变色块占着 40px 却提供不了
 * 任何可比较的信息；去掉之后一屏能多放两行。
 *
 * ⚠️ 空态文案「曲库还是空的」与「去设置曲库」是 E2E（flow-01）的定位句，别改。
 */
export default function LibraryPage() {
  type Sort = (typeof SORTS)[number]['value'];
  const [sort, setSort] = useState<Sort>('-added_at');
  const [density, toggleDensity] = useDensity();
  const [pages, setPages] = useState(1);
  const [more, setMore] = useState<Song[]>([]);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreErr, setMoreErr] = useState<string | null>(null);

  const load = useCallback(() => api.library.list({ page_size: PAGE_SIZE, sort }), [sort]);
  const { data, error, loading } = useAsync<PageOf<Song>>(load, [sort]);

  useEffect(() => {
    setPages(1);
    setMore([]);
    setMoreErr(null);
  }, [data]);

  const songs = [...(data?.items ?? []), ...more];
  const total = data?.total ?? 0;
  const hasMore = songs.length < total;

  async function loadMore() {
    setMoreBusy(true);
    setMoreErr(null);
    try {
      const next = await api.library.list({ page_size: PAGE_SIZE, sort, page: pages + 1 });
      setMore((prev) => [...prev, ...next.items]);
      setPages((p) => p + 1);
    } catch (e) {
      setMoreErr(e instanceof Error ? e.message : String(e));
    } finally {
      setMoreBusy(false);
    }
  }

  return (
    <Page>
      <PageHeader
        title="音乐库"
        subtitle={error ? '读取失败' : loading ? '读取中…' : `共 ${total} 首`}
      />

      <div className="pb-4">
        {error ? (
          <ErrorNote message={error} hint={<>检查后端是否在 <code>127.0.0.1:8080</code>。</>} />
        ) : loading ? (
          <ListSkeleton rows={10} />
        ) : songs.length === 0 ? (
          <EmptyState
            icon={<span className="text-3xl">♪</span>}
            title="曲库还是空的"
            hint="还没有导入任何歌曲。先去设置里添加一个曲库根，然后扫描一次。"
            action={{ label: '去设置曲库', to: '/settings' }}
          />
        ) : (
          <>
            <PlayAllBar songs={songs}>
              <label className="flex items-center gap-1.5 text-cap text-ink-4">
                排序
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value as Sort)}
                  className="h-8 rounded-md bg-transparent pr-1 text-nav text-ink-2 outline-0 transition-colors hover:text-ink"
                >
                  {SORTS.map((s) => (
                    <option key={s.value} value={s.value} className="bg-panel">
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={toggleDensity}
                title={density === 'cozy' ? '切换成紧凑列表' : '切换成宽松列表'}
                aria-label="切换列表密度"
                className="hidden size-8 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink min-[641px]:flex"
              >
                <svg className="ico-sm" viewBox="0 0 16 16" fill="currentColor">
                  <rect x="2" y="3.6" width="2.6" height="2.6" rx="0.7" />
                  <rect x="6.4" y="4.2" width="7.6" height="1.4" rx="0.7" />
                  <rect x="2" y="8.2" width="2.6" height="2.6" rx="0.7" />
                  <rect x="6.4" y="8.8" width="7.6" height="1.4" rx="0.7" />
                </svg>
              </button>
            </PlayAllBar>

            <SongTable songs={songs} density={density} showCover={false} />

            {moreErr && <p className="mt-3 text-cap text-accent">加载失败：{moreErr}</p>}
            {hasMore && (
              <div className="mt-6 flex justify-center">
                <button
                  type="button"
                  onClick={() => void loadMore()}
                  disabled={moreBusy}
                  className="h-9 rounded-full bg-surface px-5 text-nav text-ink-2 transition-colors hover:bg-surface-hover disabled:opacity-40"
                >
                  {moreBusy ? '加载中…' : `加载更多（还有 ${total - songs.length} 首）`}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </Page>
  );
}
