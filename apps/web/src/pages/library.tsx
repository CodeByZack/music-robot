import { useCallback, useEffect, useState } from 'react';
import type { Page as PageOf, Playlist, Song } from '@music-robot/core';
import { BrowseTabs } from '@/components/browse-tabs.tsx';
import { EmptyState } from '@/components/empty-state.tsx';
import { MenuButton } from '@/components/menu.tsx';
import { Page } from '@/components/page.tsx';
import { PlayAllBar } from '@/components/play-all.tsx';
import { ListSkeleton } from '@/components/skeleton.tsx';
import SongTable from '@/components/song-table.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
import { messageOf, useSession } from '@/lib/session.tsx';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

const PAGE_SIZE = 100;

const SORTS = [
  { value: '-added_at', label: '最近添加' },
  { value: 'title', label: '标题' },
  { value: 'artists', label: '艺人' },
  { value: 'year', label: '年份' },
] as const;

/**
 * 音乐库（歌曲视图）。
 *
 * 版式照参考图：顶部一条 **歌曲 / 专辑 / 艺人** 的 tab（右侧是排序与密度），
 * 下面一条操作行（播放全部 / 随机 / 共 N 首 / 筛选），再下面是**纯文本表格**。
 *
 * 表格**不显示封面**：参考图就是纯文本。实测还有额外好处 —— 库里不少歌没有内嵌封面，
 * 一排渐变色块占着 40px 却不提供任何可比较的信息；去掉之后一屏能多放两行。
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
  const [scrapeStatus, setScrapeStatus] = useState('');
  const [format, setFormat] = useState('');
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [batchErr, setBatchErr] = useState<string | null>(null);
  const toast = useToast();
  const { user } = useSession();
  const isAdmin = user?.role === 'admin';

  const load = useCallback(
    () =>
      api.library.list({
        page_size: PAGE_SIZE,
        sort,
        ...(scrapeStatus ? { scrape_status: scrapeStatus } : {}),
        ...(format ? { format } : {}),
      }),
    [sort, scrapeStatus, format],
  );
  const { data, error, loading } = useAsync<PageOf<Song>>(load, [sort, scrapeStatus, format]);

  useEffect(() => {
    setPages(1);
    setMore([]);
    setMoreErr(null);
    setSelected(new Set());
  }, [data]);

  const first = data?.items ?? [];
  const songs = [...first, ...more];
  const total = data?.total ?? 0;
  const hasMore = songs.length < total;

  async function loadMore() {
    setMoreBusy(true);
    setMoreErr(null);
    try {
      const next = await api.library.list({
        page_size: PAGE_SIZE,
        sort,
        page: pages + 1,
        ...(scrapeStatus ? { scrape_status: scrapeStatus } : {}),
        ...(format ? { format } : {}),
      });
      setMore((prev) => [...prev, ...next.items]);
      setPages((p) => p + 1);
    } catch (e) {
      setMoreErr(e instanceof Error ? e.message : String(e));
    } finally {
      setMoreBusy(false);
    }
  }

  function toggleRow(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function toggleAll() {
    setSelected((prev) => (prev.size >= songs.length ? new Set() : new Set(songs.map((s) => s.id))));
  }

  async function runBatch(what: string, fn: (id: number) => Promise<unknown>) {
    const ids = [...selected];
    if (ids.length === 0) return;
    setBatchErr(null);
    try {
      for (const id of ids) await fn(id);
      toast(what);
      setSelected(new Set());
    } catch (e) {
      setBatchErr(messageOf(e));
    }
  }

  return (
    <Page>
      <BrowseTabs
        active="songs"
        actions={
          <>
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
              className="flex size-8 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <svg className="ico-sm" viewBox="0 0 16 16" fill="currentColor">
                <rect x="2" y="3.6" width="2.6" height="2.6" rx="0.7" />
                <rect x="6.4" y="4.2" width="7.6" height="1.4" rx="0.7" />
                <rect x="2" y="8.2" width="2.6" height="2.6" rx="0.7" />
                <rect x="6.4" y="8.8" width="7.6" height="1.4" rx="0.7" />
              </svg>
            </button>
          </>
        }
      />

      <div className="py-4">
        {error ? (
          <ErrorNote message={error} hint={<>检查后端是否在 <code>127.0.0.1:8080</code>。</>} />
        ) : loading ? (
          <ListSkeleton rows={10} />
        ) : songs.length === 0 ? (
          <EmptyState
            icon={<span className="text-3xl">♪</span>}
            title={scrapeStatus || format ? '没有符合条件的歌' : '曲库还是空的'}
            hint={
              scrapeStatus || format
                ? '换个筛选条件试试，或者把筛选切回「全部」。'
                : '还没有导入任何歌曲。先去设置里添加一个曲库根，然后扫描一次。'
            }
            action={{ label: '去设置曲库', to: '/settings' }}
          />
        ) : (
          <>
            {selected.size > 0 ? (
              <BatchBar
                count={selected.size}
                isAdmin={isAdmin}
                onClear={() => setSelected(new Set())}
                onAddToPlaylist={(pid) => runBatch('已加入歌单', (id) => api.playlists.addSong(pid, id))}
                onFavorite={() => runBatch('已收藏', (id) => api.favorites.add(id))}
                onRescrape={() =>
                  runBatch('已开始重新刮削', (id) => api.jobs.startScrape({ song_ids: [id] }))
                }
              />
            ) : (
              <PlayAllBar songs={songs}>
                <span className="text-cap text-ink-4">共 {total} 首</span>
                <span className="mx-1 h-4 w-px bg-line" />
                <label className="flex items-center gap-1.5 text-cap text-ink-4">
                  刮削
                  <select
                    value={scrapeStatus}
                    onChange={(e) => setScrapeStatus(e.target.value)}
                    aria-label="按刮削状态筛选"
                    className="h-8 rounded-md bg-transparent pr-1 text-nav text-ink-2 outline-0 transition-colors hover:text-ink"
                  >
                    <option value="" className="bg-panel">全部</option>
                    <option value="done" className="bg-panel">已刮削</option>
                    <option value="pending" className="bg-panel">待刮削</option>
                    <option value="failed" className="bg-panel">未命中</option>
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-cap text-ink-4">
                  格式
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value)}
                    aria-label="按格式筛选"
                    className="h-8 rounded-md bg-transparent pr-1 text-nav text-ink-2 outline-0 transition-colors hover:text-ink"
                  >
                    <option value="" className="bg-panel">全部</option>
                    <option value="mp3" className="bg-panel">MP3</option>
                    <option value="flac" className="bg-panel">FLAC</option>
                    <option value="wav" className="bg-panel">WAV</option>
                    <option value="m4a" className="bg-panel">M4A</option>
                  </select>
                </label>
              </PlayAllBar>
            )}

            {batchErr && <p className="mb-2 text-cap text-accent">批量操作失败：{batchErr}</p>}

            <SongTable
              songs={songs}
              density={density}
              showCover={false}
              selected={selected}
              onToggleRow={toggleRow}
              onToggleAll={toggleAll}
            />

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

function BatchBar({
  count,
  isAdmin,
  onClear,
  onAddToPlaylist,
  onFavorite,
  onRescrape,
}: {
  count: number;
  isAdmin: boolean;
  onClear: () => void;
  onAddToPlaylist: (playlistId: number) => void;
  onFavorite: () => void;
  onRescrape: () => void;
}) {
  const loadPlaylists = useCallback(() => api.playlists.list(), []);
  const { data } = useAsync<{ items: Playlist[]; total: number }>(loadPlaylists, []);
  const mine = (data?.items ?? []).filter((p) => p.is_owner);

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-surface px-3 py-2">
      <span className="text-nav text-ink-2">已选 {count} 首</span>
      <span className="flex-1" />
      <MenuButton
        title="加入歌单"
        items={
          mine.length > 0
            ? mine.map((p) => ({ label: p.name, onClick: () => onAddToPlaylist(p.id) }))
            : [{ label: '还没有自己的歌单', onClick: () => {} }]
        }
      >
        <span className="flex h-8 shrink-0 items-center rounded-full bg-surface-hover px-3 text-nav whitespace-nowrap text-ink-2 transition-colors hover:brightness-110">
          加入歌单
        </span>
      </MenuButton>
      <button
        type="button"
        onClick={onFavorite}
        className="h-8 shrink-0 rounded-full bg-surface-hover px-3 text-nav whitespace-nowrap text-ink-2 transition-colors hover:brightness-110"
      >
        收藏
      </button>
      {isAdmin && (
        <button
          type="button"
          onClick={onRescrape}
          className="h-8 shrink-0 rounded-full bg-surface-hover px-3 text-nav whitespace-nowrap text-ink-2 transition-colors hover:brightness-110"
        >
          重新刮削
        </button>
      )}
      <button
        type="button"
        onClick={onClear}
        className="h-8 shrink-0 rounded-full px-3 text-nav whitespace-nowrap text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
      >
        取消
      </button>
    </div>
  );
}
