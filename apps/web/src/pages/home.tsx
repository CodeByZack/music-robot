import { useCallback } from 'react';
import { Link } from 'react-router';
import type { HistoryPage, Page as PageOf, Song } from '@music-robot/core';
import Cover from '@/components/cover.tsx';
import { Page } from '@/components/page.tsx';
import { SectionHeader } from '@/components/page-header.tsx';
import { Skeleton } from '@/components/skeleton.tsx';
import { api } from '@/lib/client.ts';
import { usePlayer } from '@/lib/player.tsx';
import { useSession } from '@/lib/session.tsx';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

/**
 * 首页。四个区块，从上到下：
 *
 * 1. **继续听** —— 上次在听的那首（大卡，160px 封面）
 * 2. 最近播放（横滚）
 * 3. 最近添加（横滚）
 * 4. 管理员：库状态（扫了多少 / 待刮多少）
 *
 * ⚠️ **没有断点续播**（2026-10-16 整体移除，队列与位置都不落服务端）。
 * 所以「继续听」只能说「上次在听」并从 0 开始 —— **不显示进度条**。
 * 设计上别画一个做不到的东西。
 *
 * 为什么横滚而不是折行网格：首页是「扫一眼有没有想听的」，折成一片格子海
 * 会让它变成第二个音乐库。横滚一次只露一排半，视觉上有「还有更多」的暗示。
 */
export default function HomePage() {
  const { user } = useSession();
  const player = usePlayer();
  // 最近添加：added_at 是默认排序且降序，直接就是它
  const recent = useCallback(() => api.library.list({ page_size: 14 }), []);
  const history = useCallback(() => api.history.list({ limit: 20 }), []);
  const rec = useAsync<PageOf<Song>>(recent);
  const hist = useAsync<HistoryPage>(history);

  // 后端在历史里已经带了曲目摘要（song 字段）；软删的曲目给 null，过滤掉。
  const played = (hist.data?.items ?? []).map((h) => h.song).filter((s): s is Song => Boolean(s));
  const last = played[0];
  const rest = played.slice(0, 14);
  const added = (rec.data?.items ?? []).slice(0, 14);

  return (
    <Page>
      <div className="pt-4 pb-5">
        <h1 className="text-2xl leading-8 font-semibold tracking-[-.2px] max-[640px]:text-xl">
          {user ? `${user.username}，晚上好` : '晚上好'}
        </h1>
        <div className="mt-1 text-nav text-ink-3">
          {rec.data ? `库里 ${rec.data.total} 首歌` : '读取中…'}
          {hist.data ? ` · 听过 ${hist.data.total} 次` : ''}
        </div>
      </div>

      {rec.error && <ErrorNote message={rec.error} />}

      {/* ① 继续听：只在有播放记录时出现 */}
      {last && (
        <section className="mb-8">
          <SectionHeader title="继续听" />
          <button
            type="button"
            onClick={() => player.playList([last], 0)}
            className="group flex w-full items-center gap-5 rounded-2xl bg-surface p-4 text-left transition-colors hover:bg-surface-hover max-[640px]:gap-3.5"
          >
            <Cover
              id={last.id}
              className="size-[120px] shrink-0 max-[640px]:size-[76px]"
              rounded="rounded-xl"
              glyphClass="text-3xl"
              label={last.album ?? last.title ?? ''}
            />
            <div className="min-w-0 flex-1">
              <div className="text-micro tracking-[.24em] text-ink-4 uppercase">上次在听</div>
              <div className="mt-1.5 truncate text-lead font-medium">{last.title ?? '（无标题）'}</div>
              <div className="truncate text-nav text-ink-3">{last.artists ?? '（未知歌手）'}</div>
            </div>
            <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-transform group-hover:scale-105">
              <svg className="ico-md" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                <path d="M5 3.5v9L13 8z" />
              </svg>
            </span>
          </button>
        </section>
      )}

      {/* ② 最近播放 */}
      <section className="mb-8">
        <SectionHeader
          title="最近播放"
          action={
            <Link to="/settings/stats" className="text-cap text-ink-3 transition-colors hover:text-ink">
              播放统计 →
            </Link>
          }
        />
        {hist.loading ? (
          <CardRowSkeleton />
        ) : rest.length === 0 ? (
          <p className="py-6 text-nav text-ink-3">
            还没有播放记录。去<Link to="/library" className="text-accent"> 音乐库 </Link>点一首试试。
          </p>
        ) : (
          <CardRow songs={rest} />
        )}
      </section>

      {/* ③ 最近添加 */}
      <section>
        <SectionHeader
          title="最近添加"
          action={
            <Link to="/library" className="text-cap text-ink-3 transition-colors hover:text-ink">
              全部 →
            </Link>
          }
        />
        {rec.loading ? <CardRowSkeleton /> : <CardRow songs={added} />}
      </section>
    </Page>
  );
}

/** 一行横滚的歌曲卡。点卡片 = 从这一首开始播整行。 */
function CardRow({ songs }: { songs: Song[] }) {
  const player = usePlayer();
  return (
    <div className="flex gap-4 overflow-x-auto pb-2 [scrollbar-width:thin]">
      {songs.map((s, i) => (
        <button
          key={`${s.id}-${i}`}
          type="button"
          onClick={() => player.playList(songs, i)}
          className="group w-[160px] shrink-0 text-left"
          title={`${s.title ?? '（无标题）'} — ${s.artists ?? '（未知歌手）'}`}
        >
          <div className="relative">
            <Cover
              id={s.id}
              className="aspect-square w-full"
              rounded="rounded-lg"
              glyphClass="text-3xl"
              label={s.album ?? s.title ?? ''}
            />
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="flex size-12 scale-90 items-center justify-center rounded-full bg-accent text-white opacity-0 shadow-[0_6px_20px_rgba(0,0,0,.55)] transition-all duration-200 group-hover:scale-100 group-hover:opacity-100">
                <svg className="ico-md" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                  <path d="M5 3.5v9L13 8z" />
                </svg>
              </span>
            </span>
          </div>
          <div
            className={[
              'mt-2.5 overflow-hidden text-nav font-medium text-ellipsis whitespace-nowrap',
              player.song?.id === s.id ? 'text-accent' : 'group-hover:text-ink',
            ].join(' ')}
          >
            {s.title ?? '（无标题）'}
          </div>
          <div className="overflow-hidden text-xs leading-5 text-ellipsis whitespace-nowrap text-ink-3">
            {s.artists ?? '（未知歌手）'}
          </div>
        </button>
      ))}
    </div>
  );
}

/** 横滚区的骨架：形状与真卡片一致，载入完成不会跳。 */
function CardRowSkeleton() {
  return (
    <div className="flex gap-4 overflow-hidden" aria-hidden>
      {Array.from({ length: 7 }).map((_, i) => (
        <div key={i} className="w-[160px] shrink-0">
          <Skeleton className="aspect-square w-full rounded-lg" />
          <Skeleton className="mt-2.5 h-3.5 w-3/4" />
          <Skeleton className="mt-1.5 h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}
