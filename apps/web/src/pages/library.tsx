import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { Page as PageOf, Playlist, Song } from '@music-robot/core';
import { EmptyState } from '@/components/empty-state.tsx';
import { MenuButton } from '@/components/menu.tsx';
import { Page } from '@/components/page.tsx';
import { PageHeader } from '@/components/page-header.tsx';
import { PlayAllBar } from '@/components/play-all.tsx';
import { ListSkeleton } from '@/components/skeleton.tsx';
import SongTable from '@/components/song-table.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
import { messageOf, useSession } from '@/lib/session.tsx';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

/** 每页拉多少。200 是后端上限，100 让「加载更多」不至于等太久。 */
const PAGE_SIZE = 100;

const SORTS = [
  { value: '-added_at', label: '最近添加' },
  { value: 'title', label: '标题' },
  { value: 'artists', label: '歌手' },
  { value: 'year', label: '年份' },
] as const;

/**
 * 音乐库列表。
 *
 * ## 2026-11-04 界面改版
 *
 * 统一的 PageHeader / 工具栏（播放全部 / 随机 / 排序 / 密度）/ 骨架屏 / 空态指路 /
 * **分页加载** / **批量操作**（勾选若干首 → 加歌单、收藏、重新刮削）。
 *
 * ## 为什么必须分页
 *
 * 后端 `page_size` 上限就是 200。1200 首的库以前只显示前 200 首，
 * 第 201 首永远看不到 —— 那不是「加载慢」，是**数据不在页面上**。
 *
 * ⚠️ 空态文案「曲库还是空的」与链接「去设置曲库」是 E2E（flow-01）的定位句，别改。
 */
export default function LibraryPage() {
  type Sort = (typeof SORTS)[number]['value'];
  const [sort, setSort] = useState<Sort>('-added_at');
  // 两个筛选。取值空串 = 不过滤（`undefined` 才不会进 query）。
  const [scrapeStatus, setScrapeStatus] = useState('');
  const [format, setFormat] = useState('');
  const [density, toggleDensity] = useDensity();
  const [pages, setPages] = useState(1);
  const [more, setMore] = useState<Song[]>([]);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreErr, setMoreErr] = useState<string | null>(null);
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

  // 换排序 / 重新载入 → 丢掉追加的那几页与已选集合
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
    setSelected((prev) =>
      prev.size >= songs.length ? new Set() : new Set(songs.map((s) => s.id)),
    );
  }

  /** 批量动作统一收口：报错就地显示，成功给一条轻提示并清空选择。 */
  async function runBatch(what: string, fn: (id: number) => Promise<unknown>) {
    const ids = [...selected];
    if (ids.length === 0) return;
    setBatchErr(null);
    try {
      // 逐首串行发：一次几百个并发请求会把后端连接池打满
      for (const id of ids) await fn(id);
      toast(what);
      setSelected(new Set());
    } catch (e) {
      setBatchErr(messageOf(e));
    }
  }

  return (
    <Page>
      <PageHeader
        title="音乐库"
        subtitle={error ? '读取失败' : loading ? '读取中…' : `共 ${total} 首`}
        actions={
          isAdmin ? (
            <Link
              to="/settings"
              className="h-9 rounded-full bg-surface px-4 text-nav leading-9 text-ink-2 transition-colors hover:bg-surface-hover"
            >
              扫描入库
            </Link>
          ) : undefined
        }
      />

      {error ? (
        <ErrorNote message={error} hint={<>检查后端是否在 <code>127.0.0.1:8080</code>。</>} />
      ) : loading ? (
        <ListSkeleton rows={10} />
      ) : songs.length === 0 ? (
        <EmptyState
          icon={<span className="text-3xl">♪</span>}
          title={scrapeStatus || format ? '没有符合条件的歌' : '曲库还是空的'}
          hint="还没有导入任何歌曲。先去设置里添加一个曲库根，然后扫描一次。"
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
              <label className="flex items-center gap-1.5 text-cap text-ink-3">
                刮削
                <select
                  value={scrapeStatus}
                  onChange={(e) => setScrapeStatus(e.target.value)}
                  aria-label="按刮削状态筛选"
                  className="h-9 rounded-full bg-surface px-3 text-nav text-ink-2 outline-0 transition-colors hover:bg-surface-hover"
                >
                  <option value="">全部</option>
                  <option value="done">已刮削</option>
                  <option value="pending">待刮削</option>
                  <option value="failed">未命中</option>
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-cap text-ink-3">
                格式
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value)}
                  aria-label="按格式筛选"
                  className="h-9 rounded-full bg-surface px-3 text-nav text-ink-2 outline-0 transition-colors hover:bg-surface-hover"
                >
                  <option value="">全部</option>
                  <option value="mp3">MP3</option>
                  <option value="flac">FLAC</option>
                  <option value="wav">WAV</option>
                  <option value="m4a">M4A</option>
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-cap text-ink-3">
                排序
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value as Sort)}
                  className="h-9 rounded-full bg-surface px-3 text-nav text-ink-2 outline-0 transition-colors hover:bg-surface-hover"
                >
                  {SORTS.map((s) => (
                    <option key={s.value} value={s.value}>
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
                className="flex h-9 items-center gap-2 rounded-full bg-surface px-3.5 text-nav text-ink-2 transition-colors hover:bg-surface-hover"
              >
                <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden>
                  <path d="M2 4h12M2 8h12M2 12h12" />
                </svg>
                {density === 'cozy' ? '宽松' : '紧凑'}
              </button>
            </PlayAllBar>
          )}

          {batchErr && <p className="mb-2 text-cap text-accent">批量操作失败：{batchErr}</p>}

          <SongTable
            songs={songs}
            density={density}
            selected={selected}
            onToggleRow={toggleRow}
            onToggleAll={toggleAll}
          />

          {moreErr && <p className="mt-3 text-cap text-accent">加载失败：{moreErr}</p>}
          {hasMore && (
            <div className="mt-5 flex justify-center">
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
    </Page>
  );
}

/**
 * 批量操作条。选中至少一首时**原地替换**工具栏 —— 不另加一行，
 * 否则表格会往下跳一格，正在点的东西就跑了。
 */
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
  // 歌单列表只在批量条出现时拉一次（曲库平时不该为它发请求）
  const loadPlaylists = useCallback(() => api.playlists.list(), []);
  const { data } = useAsync<{ items: Playlist[]; total: number }>(loadPlaylists, []);
  const mine = (data?.items ?? []).filter((p) => p.is_owner);

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg bg-surface px-3 py-2">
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
        <span className="flex h-8 shrink-0 items-center whitespace-nowrap rounded-full bg-surface-hover px-3 text-nav text-ink-2 transition-colors hover:brightness-110">
          加入歌单
        </span>
      </MenuButton>
      <button
        type="button"
        onClick={onFavorite}
        className="h-8 shrink-0 whitespace-nowrap rounded-full bg-surface-hover px-3 text-nav text-ink-2 transition-colors hover:brightness-110"
      >
        收藏
      </button>
      {isAdmin && (
        <button
          type="button"
          onClick={onRescrape}
          className="h-8 shrink-0 whitespace-nowrap rounded-full bg-surface-hover px-3 text-nav text-ink-2 transition-colors hover:brightness-110"
        >
          重新刮削
        </button>
      )}
      <button
        type="button"
        onClick={onClear}
        className="h-8 shrink-0 whitespace-nowrap rounded-full px-3 text-nav text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
      >
        取消
      </button>
    </div>
  );
}
