import { useCallback, useMemo } from 'react';
import { Link } from 'react-router';
import type { HistoryPage, Page as PageOf, Song } from '@music-robot/core';
import Cover from '@/components/cover.tsx';
import { FormatBadge } from '@/components/format-badge.tsx';
import { Page } from '@/components/page.tsx';
import { SectionHeader } from '@/components/page-header.tsx';
import { GridSkeleton } from '@/components/skeleton.tsx';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { usePlayer } from '@/lib/player.tsx';
import { useSession } from '@/lib/session.tsx';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

/**
 * 首页。三段，照参考图：
 *
 * 1. **继续收听** —— 横向大卡：封面 + 标题/格式 + 歌手—专辑 + 时间行 + 「继续播放」
 * 2. **最近添加** —— 6 列网格（不是横滚）
 * 3. **最近播放** —— 紧凑表格（带小封面）
 *
 * ⚠️ **服务端没有断点续播**（2026-10-16 整体移除；2026-11-06 只在浏览器里存了
 * 「当前这一场」，见 lib/player.tsx）。历史行里没有进度，所以卡片那行时间是
 * 「上次播放的时间 + 时长」，**不是进度条** —— 参考图里 01:35 / 04:12 的进度条
 * 我们画不出来，画了就是假的。
 */
export default function HomePage() {
  const { user } = useSession();
  const player = usePlayer();
  // 12 张：宽屏上一行能排 8~10 个，6 张会剩下空轨道（右边空一片）。
  const recent = useCallback(() => api.library.list({ page_size: 12 }), []);
  // 多要一些行：下面按歌曲去重之后还要凑够 6 行（同一首连听几遍很常见）
  const history = useCallback(() => api.history.list({ limit: 30 }), []);
  const rec = useAsync<PageOf<Song>>(recent);
  const hist = useAsync<HistoryPage>(history);

  /**
   * 「最近播放」按**歌曲**去重，保留最近那一次。
   *
   * 一次播放 = 一条历史（统计要用，不能合），所以同一首歌连听三遍这里就是三行一模一样的
   * —— 用户 2026-11-06 截图问「怎么出现三条记录了」。这块回答的是「最近听过哪些歌」，
   * 重复只是噪音；播放次数归「播放统计」。
   */
  const played = useMemo(() => {
    const seen = new Set<number>();
    const out: Song[] = [];
    for (const item of hist.data?.items ?? []) {
      const s = item.song;
      if (!s || seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(s);
    }
    return out;
  }, [hist.data]);
  const last = played[0];
  const lastPlayedAt = hist.data?.items[0]?.played_at ?? null;
  const added = rec.data?.items ?? [];

  return (
    <Page>
      <div className="pt-4 pb-5">
        <h1 className="text-2xl leading-8 font-semibold tracking-[-.2px] max-[640px]:text-xl">
          {user ? `${user.username}，晚上好` : '晚上好'}
        </h1>
        <div className="mt-1 text-nav text-ink-3">
          {rec.data ? `${rec.data.total} 首歌曲` : '读取中…'}
          {hist.data ? ` · 听过 ${hist.data.total} 次` : ''}
        </div>
      </div>

      {rec.error && <ErrorNote message={rec.error} />}

      {/* ① 继续收听 */}
      {last && (
        <section className="mb-9">
          <SectionHeader title="继续收听" />
          <div className="flex flex-wrap items-center gap-5 rounded-xl bg-surface p-4">
            <Cover
              id={last.id}
              className="size-[96px] shrink-0 max-[640px]:size-[72px]"
              rounded="rounded-lg"
              glyphClass="text-2xl"
              label={last.album ?? last.title ?? ''}
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="truncate text-lead font-medium">{last.title ?? '（无标题）'}</span>
                <FormatBadge format={last.format} bitrate={last.bitrate_bps} />
              </div>
              <div className="mt-1 truncate text-nav text-ink-3">
                {last.artists ?? '（未知歌手）'}
                {last.album ? <span className="text-ink-4"> — {last.album}</span> : null}
              </div>
              <div className="mt-2 flex items-center gap-3 text-cap text-ink-4 tabular-nums">
                {lastPlayedAt !== null && <span>上次播放 {fmtClock(lastPlayedAt)}</span>}
                <span className="h-3 w-px bg-line" />
                <span>{mmss(last.duration_ms)}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => player.playList([last], 0)}
              className="flex h-9 shrink-0 items-center gap-2 rounded-full bg-accent px-4 text-nav font-medium text-white transition-colors hover:bg-accent-hover"
            >
              <svg className="ico-sm" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                <path d="M5 3.5v9L13 8z" />
              </svg>
              继续播放
            </button>
          </div>
        </section>
      )}

      {/* ② 最近添加 */}
      <section className="mb-9">
        <SectionHeader
          title="最近添加"
          action={
            <Link to="/library" className="text-cap text-ink-3 transition-colors hover:text-ink">
              查看全部
            </Link>
          }
        />
        {rec.loading ? (
          <GridSkeleton count={6} />
        ) : (
          // 与专辑 / 歌单 / 歌手页同一个网格模板。以前这里写死 6 列，结果封面比别的页面还大
          // （2026-11-06 用户：图片有点大了，对比着看的话）。
          <div className="grid gap-x-4 gap-y-6 [grid-template-columns:repeat(auto-fill,minmax(144px,1fr))]">
            {added.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => player.playList(added, added.indexOf(s))}
                className="group min-w-0 text-left"
                title={`${s.title ?? '（无标题）'} — ${s.artists ?? '（未知歌手）'}`}
              >
                <Cover
                  id={s.id}
                  className="aspect-square w-full"
                  rounded="rounded-lg"
                  glyphClass="text-3xl"
                  label={s.album ?? s.title ?? ''}
                />
                <div className="mt-2.5 overflow-hidden text-nav font-medium text-ellipsis whitespace-nowrap group-hover:text-accent">
                  {s.title ?? '（无标题）'}
                </div>
                <div className="overflow-hidden text-xs leading-5 text-ellipsis whitespace-nowrap text-ink-3">
                  {s.artists ?? '（未知歌手）'}
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* ③ 最近播放 */}
      <section>
        <SectionHeader
          title="最近播放"
          action={
            <Link to="/settings/stats" className="text-cap text-ink-3 transition-colors hover:text-ink">
              播放统计
            </Link>
          }
        />
        {hist.loading ? (
          <GridSkeleton count={3} />
        ) : played.length === 0 ? (
          <p className="py-6 text-nav text-ink-3">
            还没有播放记录。去<Link to="/library" className="text-accent"> 音乐库 </Link>点一首试试。
          </p>
        ) : (
          <SongTable songs={played.slice(0, 6)} showAlbum />
        )}
      </section>
    </Page>
  );
}

/** 毫秒 → `11-05 20:24`（本地时间）。「上次播放」只需要到分钟。 */
function fmtClock(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 毫秒 → `4:12`。 */
function mmss(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return '—';
  const t = Math.round(ms / 1000);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
