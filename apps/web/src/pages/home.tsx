import { useCallback, useEffect, useRef, useState } from 'react';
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
  // 第一条历史的时间 = 「上次在听」的时间。通栏卡片的右侧需要它来配重。
  const lastPlayedAt = hist.data?.items[0]?.played_at ?? null;
  const rest = played.slice(0, 14);
  const added = (rec.data?.items ?? []).slice(0, 14);

  return (
    <Page narrow>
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
              <div className="truncate text-nav text-ink-3">
                {last.artists ?? '（未知歌手）'}
                {last.album ? <span className="text-ink-4"> · {last.album}</span> : null}
              </div>
              {/* 没有断点续播，所以这里给的是「什么时候听的」，不是进度条 */}
              {lastPlayedAt !== null && (
                <div className="mt-0.5 text-cap text-ink-4">上次播放 {fmtClock(lastPlayedAt)}</div>
              )}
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

/**
 * 一行横滚的歌曲卡。点卡片 = 从这一首开始播整行。
 *
 * ## 为什么不要滚动条、要左右箭头
 *
 * 那条横向滚动条在深色界面上比封面本身还显眼（用户 2026-11-05 反馈「很丑」），
 * 所以隐藏掉；但「右边还有东西」必须有个提示，否则用户以为就只有这几张。
 * 做法：悬停这一行时两侧出现圆形箭头，滚到头 / 滚到边就隐藏那一侧。
 *
 * hover 分两层：**卡片用无名 group**（只让自己那张浮出播放键），
 * **整行用 group/row**（让箭头出现）。混用会导致鼠标扫过一行时七个播放键同时亮。
 */
function CardRow({ songs }: { songs: Song[] }) {
  const player = usePlayer();
  const scroller = useRef<HTMLDivElement | null>(null);
  const [edge, setEdge] = useState({ left: false, right: false });

  const sync = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setEdge({ left: el.scrollLeft > 8, right: el.scrollLeft < max - 8 });
  }, []);

  // 歌曲换了 / 窗口变了，可滚范围就变了
  useEffect(() => {
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, [songs, sync]);

  function nudge(dir: 1 | -1) {
    const el = scroller.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.8), behavior: "smooth" });
  }

  return (
    <div className="group/row relative">
      <div
        ref={scroller}
        onScroll={sync}
        className="no-scrollbar flex gap-4 overflow-x-auto pb-1"
      >
        {songs.map((s, i) => (
          <button
            key={`${s.id}-${i}`}
            type="button"
            onClick={() => player.playList(songs, i)}
            className="group w-[160px] shrink-0 text-left"
            title={`${s.title ?? "（无标题）"} — ${s.artists ?? "（未知歌手）"}`}
          >
            <div className="relative">
              <Cover
                id={s.id}
                className="aspect-square w-full"
                rounded="rounded-lg"
                glyphClass="text-3xl"
                label={s.album ?? s.title ?? ""}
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
                "mt-2.5 overflow-hidden text-nav font-medium text-ellipsis whitespace-nowrap",
                player.song?.id === s.id ? "text-accent" : "group-hover:text-ink",
              ].join(" ")}
            >
              {s.title ?? "（无标题）"}
            </div>
            <div className="overflow-hidden text-xs leading-5 text-ellipsis whitespace-nowrap text-ink-3">
              {s.artists ?? "（未知歌手）"}
            </div>
          </button>
        ))}
      </div>

      {/* 箭头：只在悬停这一行时出现；滚到左/右尽头就隐藏那一侧。 */}
      {edge.left && <Arrow side="left" onClick={() => nudge(-1)} />}
      {edge.right && <Arrow side="right" onClick={() => nudge(1)} />}
    </div>
  );
}

const ARROW_BASE =
  "absolute top-[72px] flex size-9 -translate-y-1/2 items-center justify-center rounded-full bg-panel/90 text-ink opacity-0 shadow-[0_6px_20px_#000a] ring-1 ring-white/10 backdrop-blur transition-opacity hover:bg-surface-hover group-hover/row:opacity-100";

function Arrow({ side, onClick }: { side: "left" | "right"; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={side === "left" ? "向左滚动" : "向右滚动"}
      className={[ARROW_BASE, side === "left" ? "left-1" : "right-1"].join(" ")}
    >
      <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        <path d={side === "left" ? "M10 3.5 5 8l5 4.5" : "M6 3.5 11 8l-5 4.5"} />
      </svg>
    </button>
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

/** 毫秒 → `11-05 20:24`（本地时间）。「上次播放」只需要到分钟。 */
function fmtClock(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
