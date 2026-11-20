import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PlayMode, Song } from '@music-robot/core';
import { Link, useLocation } from 'react-router';
import Cover from '@/components/cover.tsx';
import { api } from '@/lib/client.ts';
import { usePlayer } from '@/lib/player.tsx';

/** 毫秒 → `1:12`。 */
function clock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const total = Math.floor(ms / 1000);
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}

interface LyricLine {
  ms: number;
  text: string;
}

/** 这些行是歌词文件头/版权 credits，不是正在唱的词。 */
function isCredit(text: string): boolean {
  const t = text.trim();
  if (/^(作词|作曲|编曲|制作人|配唱编写|配唱|和声|录音|混音|母带|吉他|贝斯|鼓|弦乐|监制|出品|发行|词|曲|OP|SP)\s*[:：]/i.test(t)) return true;
  return /版权管理方|主题推广曲|电影《|^演唱\s*[:：]|^原唱\s*[:：]/.test(t);
}

/** 解析 `[mm:ss.xx]`；和全屏播放页同一套规则，CRLF 也要吃。 */
function parseLrc(raw: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const line of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/.exec(line);
    const text = m?.[3]?.trim();
    if (m && text && !isCredit(text)) out.push({ ms: Number(m[1]) * 60_000 + Math.round(Number(m[2]) * 1000), text });
  }
  return out;
}

/** 当前那一行。有时间轴取真同步；没有就按进度等比猜。 */
function currentLyric(lines: LyricLine[], positionMs: number, durationMs: number): string {
  if (lines.length === 0) return '';
  if ((lines[0]?.ms ?? -1) >= 0) {
    let idx = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line || line.ms > positionMs) break;
      idx = i;
    }
    return lines[idx]?.text ?? '';
  }
  if (durationMs <= 0) return lines[0]?.text ?? '';
  return lines[Math.min(lines.length - 1, Math.floor((positionMs / durationMs) * lines.length))]?.text ?? '';
}

const MODE_LABEL: Record<PlayMode, string> = {
  order: '顺序播放',
  shuffle: '随机播放',
  'repeat-all': '列表循环',
  'repeat-one': '单曲循环',
};

function ModeIcon({ mode }: { mode: PlayMode }) {
  if (mode === 'order') {
    return (
      <svg className="ico-lg" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
        <path d="M2 4h12M2 8h12M2 12h7" />
      </svg>
    );
  }
  if (mode === 'shuffle') {
    return (
      <svg className="ico-lg" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 5h2.5l7 6H14" />
        <path d="M2 11h2.5l7-6H14" />
        <path d="M12 3.2 14 5l-2 1.8" />
        <path d="M12 9.2 14 11l-2 1.8" />
      </svg>
    );
  }
  return (
    <svg className="ico-md" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8a5 5 0 0 1 5-5h3.5" />
      <path d="M9.5 1.2 11.7 3 9.5 4.8" />
      <path d="M13 8a5 5 0 0 1-5 5H4.5" />
      <path d="M6.5 14.8 4.3 13l2.2-1.8" />
      {mode === 'repeat-one' && <path d="M8 6.6v3" />}
    </svg>
  );
}

/**
 * 播放条左侧要给侧栏让位：桌面 200–300 自适应，1051–1180 收成 64 图标轨，
 * <900 侧栏整条消失。用 matchMedia 跟 Shell 的断点保持一致，不猜宽度。
 */
function useSideOffset(): { left: number; mobile: boolean } {
  const [v, setV] = useState({ left: 0, mobile: false });
  useEffect(() => {
    // 直接量侧栏，而不是猜断点：用户手动收起成 64 导轨时，播放条也要跟着左移。
    const measure = () => {
      const aside = document.querySelector('aside');
      const width = aside ? Math.round(aside.getBoundingClientRect().width) : 0;
      const mobile = window.matchMedia('(max-width: 900px)').matches;
      setV({ left: mobile ? 0 : width, mobile });
    };
    measure();
    const aside = document.querySelector('aside');
    const ro = aside ? new ResizeObserver(measure) : null;
    if (aside && ro) ro.observe(aside);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  return v;
}

/**
 * 底部**固定长条**（2026-11-19 用户：参考设计稿，放在右边最下面一条；
 * 不要再把播放键和进度条竖着排）。
 *
 * 形态：左边缘从侧栏右边开始，右边缘贴视口；高度 80；一条横向 flex：
 * 封面/歌名 → 上一首/播放/下一首 → 时间/进度/时长 → 模式/队列。
 * 不再拖拽、不再收成一圈 —— 固定条把这两件事的入口都收掉了。
 */
export default function PlayerBar() {
  const location = useLocation();
  const {
    song,
    playing,
    positionMs,
    durationMs,
    toggle,
    next,
    prev,
    seek,
    cycleMode,
    queue,
    queueSongs,
    playList,
  } = usePlayer();
  const [queueOpen, setQueueOpen] = useState(false);
  // 设置、歌曲编辑都是全屏工作区：不要在底部再压一条 mini player。
  const hideMiniPlayer =
    location.pathname.startsWith('/settings') || /^\/songs\/[^/]+\/edit(?:\/|$)/.test(location.pathname);
  const [lyricLines, setLyricLines] = useState<LyricLine[]>([]);
  const { left, mobile } = useSideOffset();

  useEffect(() => {
    let alive = true;
    setLyricLines([]);
    if (!song) return;
    api.library
      .song(song.id)
      .then(({ song: detail }) => {
        if (!alive) return;
        const timed = parseLrc(detail.timed_lyrics ?? '');
        const plain = parseLrc(detail.lyrics ?? '');
        if (timed.length > 0) setLyricLines(timed);
        else if (plain.length > 0) setLyricLines(plain);
        else {
          setLyricLines(
            (detail.lyrics ?? '')
              .split(/\r?\n/)
              .map((t) => t.trim())
              .filter(Boolean)
              .filter((text) => !isCredit(text))
              .map((text) => ({ ms: -1, text })),
          );
        }
      })
      .catch(() => {
        if (alive) setLyricLines([]);
      });
    return () => {
      alive = false;
    };
  }, [song?.id]);

  useEffect(() => {
    if (hideMiniPlayer) setQueueOpen(false);
  }, [hideMiniPlayer]);

  useEffect(() => {
    if (!queueOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQueueOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [queueOpen]);

  if (!song || hideMiniPlayer) return null;
  const pct = durationMs > 0 ? Math.min(100, (positionMs / durationMs) * 100) : 0;
  const lyric = currentLyric(lyricLines, positionMs, durationMs);
  const bottom = mobile ? 80 : 88;

  return createPortal(
    <>
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40" style={{ paddingLeft: left }}>
        <div className="pointer-events-auto flex h-[88px] items-center gap-[18px] border-t border-line bg-[rgba(12,12,14,.94)] px-4 backdrop-blur-[18px] backdrop-saturate-150 max-[900px]:h-[80px] max-[900px]:gap-2 max-[900px]:px-3">
          <Link
            to="/now"
            title="正在播放"
            draggable={false}
            className="flex min-w-0 shrink items-center gap-2.5 max-[900px]:flex-1 min-[901px]:max-w-[300px]"
          >
            <Cover
              id={song.id}
              className="size-12 shrink-0 transition-colors hover:brightness-110 max-[900px]:size-11"
              rounded="rounded-md"
              glyphClass="text-sm"
            />
            <div className="min-w-0 max-w-[210px] max-[1200px]:max-w-[150px] max-[950px]:max-w-[120px] max-[900px]:max-w-none max-[900px]:flex-1">
              <div className="overflow-hidden text-lead font-medium text-ellipsis whitespace-nowrap">
                {song.title ?? '（无标题）'}
              </div>
              <div
                className="mt-0.5 overflow-hidden text-cap leading-4 text-ellipsis whitespace-nowrap text-ink-3"
                title={[song.artists, song.album].filter(Boolean).join(' · ')}
              >
                {song.artists ?? '（未知歌手）'}
                {song.album && <span className="text-ink-4"> · {song.album}</span>}
              </div>
            </div>
          </Link>


          <div className="flex shrink-0 items-center gap-3">
            <button
              onClick={prev}
              title="上一首"
              className="flex size-9 items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <svg className="ico-md" viewBox="0 0 16 16" fill="currentColor">
                <path d="M12.5 4v8l-6-4z" />
                <path d="M3.5 4h1.2v8H3.5z" />
              </svg>
            </button>
            <button
              onClick={toggle}
              title={playing ? '暂停' : '播放'}
              className="flex size-11 items-center justify-center rounded-full bg-accent-strong text-canvas transition-transform hover:scale-105"
            >
              {playing ? (
                <svg className="ico-lg" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M5 3.5h2.4v9H5zM8.6 3.5H11v9H8.6z" />
                </svg>
              ) : (
                <svg className="ico-lg translate-x-[1px]" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M5 3.5v9L13 8z" />
                </svg>
              )}
            </button>
            <button
              onClick={next}
              title="下一首"
              className="flex size-9 items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <svg className="ico-md" viewBox="0 0 16 16" fill="currentColor">
                <path d="M3.5 4v8l6-4z" />
                <path d="M11.3 4h1.2v8h-1.2z" />
              </svg>
            </button>
          </div>

          <div className="hidden min-w-0 shrink-0 items-center justify-start gap-2 min-[901px]:flex min-[901px]:w-[180px] min-[1000px]:w-[240px] min-[1200px]:w-[300px]">
            <span className="shrink-0 text-cap text-ink-4" aria-hidden>♪</span>
            <span className={`min-w-0 truncate text-sm tracking-[0.04em] ${lyric ? 'text-ink-2' : 'text-ink-4'}`}>
              {lyric || '暂无歌词'}
            </span>
          </div>

          <div className="flex min-w-0 flex-1 items-center gap-2 max-[640px]:justify-end">
            <div className="flex min-w-0 flex-1 items-center gap-2 max-[640px]:hidden">
            <span className="shrink-0 text-note text-ink-3 tabular-nums">{clock(positionMs)}</span>
            <Progress positionMs={positionMs} durationMs={durationMs} pct={pct} seek={seek} />
            <span className="shrink-0 text-note text-ink-3 tabular-nums">{clock(durationMs)}</span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              onClick={cycleMode}
              title={MODE_LABEL[queue.mode]}
              className={[
                'hidden size-10 items-center justify-center rounded-full transition-colors hover:bg-surface-hover min-[1100px]:flex',
                queue.mode === 'order' ? 'text-ink-2' : 'text-accent',
              ].join(' ')}
            >
              <ModeIcon mode={queue.mode} />
            </button>
            <button
              type="button"
              onClick={() => setQueueOpen((v) => !v)}
              title="播放队列"
              aria-label="播放队列"
              aria-expanded={queueOpen}
              className={[
                'flex size-10 items-center justify-center rounded-full transition-colors hover:bg-surface-hover',
                queueOpen ? 'bg-surface text-ink' : 'text-ink-2',
              ].join(' ')}
            >
              <svg className="ico-lg" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M6.4 4h7.6M6.4 8h7.6M6.4 12h7.6" />
                <path d="M1.8 5.3v5.4L5.2 8z" fill="currentColor" stroke="none" />
              </svg>
            </button>
          </div>
          </div>
        </div>
      </div>

      {queueOpen && (
        <QueueDrawer
          songs={queueSongs}
          currentId={song.id}
          bottom={bottom}
          onPick={(i) => {
            playList(queueSongs, i);
            setQueueOpen(false);
          }}
          onClose={() => setQueueOpen(false)}
        />
      )}
    </>,
    document.body,
  );
}

/** 单行进度：12px 命中区 + 3px 视觉线；按下/拖动都跳转。 */
function Progress({
  positionMs,
  durationMs,
  pct,
  seek,
}: {
  positionMs: number;
  durationMs: number;
  pct: number;
  seek: (ms: number) => void;
}) {
  const seeking = useRef(false);
  function seekAt(el: HTMLElement, clientX: number) {
    if (durationMs <= 0) return;
    const r = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    seek(ratio * durationMs);
  }
  // positionMs 参与渲染（父组件用它算 pct/时间），这里只是保留参数名，避免 lint 误报。
  void positionMs;
  return (
    <div
      data-no-drag
      className="group relative flex h-3 min-w-0 flex-1 cursor-pointer items-center"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        seeking.current = true;
        seekAt(e.currentTarget, e.clientX);
      }}
      onPointerMove={(e) => {
        if (seeking.current) seekAt(e.currentTarget, e.clientX);
      }}
      onPointerUp={(e) => {
        seeking.current = false;
        e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => {
        seeking.current = false;
      }}
    >
      <div className="h-[3px] w-full rounded-full bg-white/15">
        <i className="block h-full rounded-full bg-accent" style={{ width: pct + '%' }} />
      </div>
      <span
        className="pointer-events-none absolute size-2 -translate-x-1/2 rounded-full bg-ink opacity-0 transition-opacity group-hover:opacity-100"
        style={{ left: pct + '%' }}
      />
    </div>
  );
}

/** 右侧滑入的播放队列。挂 portal，和播放条同层。 */
function QueueDrawer({
  songs,
  currentId,
  bottom,
  onPick,
  onClose,
}: {
  songs: Song[];
  currentId: number;
  bottom: number;
  onPick: (i: number) => void;
  onClose: () => void;
}) {
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-50">
      <button
        type="button"
        aria-label="关闭播放队列"
        onClick={onClose}
        className="pointer-events-auto absolute inset-x-0 top-0 bg-black/35"
        style={{ bottom }}
      />
      <aside
        className="pointer-events-auto anim-panel absolute top-0 right-0 flex w-[340px] flex-col border-l border-line bg-float shadow-[-20px_0_60px_#000a] max-[640px]:w-[86vw]"
        style={{ bottom }}
        role="dialog"
        aria-label="播放队列"
      >
        <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line-weak px-4">
          <b className="text-lead font-medium">播放队列</b>
          <span className="text-cap text-ink-4">{songs.length} 首</span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            title="关闭"
            aria-label="关闭播放队列"
            className="flex size-8 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
              <path d="m4 4 8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-auto p-2">
          {songs.map((s, i) => {
            const current = s.id === currentId;
            return (
              <li key={s.id + '-' + i}>
                <button
                  type="button"
                  onClick={() => onPick(i)}
                  className={[
                    'flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-surface-hover',
                    current ? 'bg-[rgba(255,255,255,.055)] text-ink' : 'text-ink-2',
                  ].join(' ')}
                >
                  <span className="w-5 shrink-0 text-center text-cap text-ink-4 tabular-nums">
                    {current ? '▶' : i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-nav">{s.title ?? '（无标题）'}</span>
                    <span className="block truncate text-micro text-ink-4">{s.artists ?? '（未知歌手）'}</span>
                  </span>
                  <span className="shrink-0 text-micro text-ink-4 tabular-nums">{clock((s.duration_ms ?? 0))}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>
    </div>,
    document.body,
  );
}