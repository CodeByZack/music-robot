import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { PlayMode, Song } from '@music-robot/core';
import Cover from '@/components/cover.tsx';
import { api } from '@/lib/client.ts';
import { useOverlayClose, useEscapeToClose } from '@/lib/use-overlay-close.ts';
import { usePlayer } from '@/lib/player.tsx';
import { useAsync } from '@/lib/use-async.tsx';

type SongWithLyrics = Song & { lyrics?: string | null; timed_lyrics?: string | null };

/** 一行歌词：`ms` 为 -1 表示这行没有时间轴。 */
interface LyricLine {
  ms: number;
  text: string;
}

/**
 * `[mm:ss]` / `[mm:ss.xx]` / `[m:ss.xxx]` 行解析成带时间轴的歌词。没有时间轴的行丢掉。
 *
 * ⚠️ **必须先收拾换行符**：库里的 LRC 大量是 CRLF（Windows 下载器写的），
 * 只 `split('\n')` 的话每行末尾都挂着一个 `\r` —— 而 JS 正则里的 `.` **不匹配 `\r`**
 * （它是行终止符），于是 `(.*)$` 永远匹配不上、整首歌词退回「裸文本」，
 * 页面上就是每行前面挂着一串 `[00:25.89]`（用户 2026-11-06 截图问「歌词咋回事」）。
 * 用 `split(/\r?\n/)` 一步解决，顺带吃掉行首 BOM。
 */
function parseLrc(raw: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const line of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/.exec(line);
    const text = m?.[3]?.trim();
    if (m && text) out.push({ ms: Number(m[1]) * 60_000 + Math.round(Number(m[2]) * 1000), text });
  }
  return out;
}

function clock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const t = Math.floor(ms / 1000);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

const MODE_LABEL: Record<PlayMode, string> = {
  order: '顺序播放',
  shuffle: '随机播放',
  'repeat-all': '列表循环',
  'repeat-one': '单曲循环',
};

function ModeIcon({ mode }: { mode: PlayMode }) {
  if (mode === 'shuffle') {
    return (
      <svg className="ico-xl" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 5h2.5l7 6H14" /><path d="M2 11h2.5l7-6H14" />
        <path d="M12 3.2 14 5l-2 1.8" /><path d="M12 9.2 14 11l-2 1.8" />
      </svg>
    );
  }
  if (mode === 'order') {
    return (
      <svg className="ico-xl" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
        <path d="M2 4h12M2 8h12M2 12h7" />
      </svg>
    );
  }
  return (
    <svg className="ico-xl" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8a5 5 0 0 1 5-5h3.5" /><path d="M9.5 1.2 11.7 3 9.5 4.8" />
      <path d="M13 8a5 5 0 0 1-5 5H4.5" /><path d="M6.5 14.8 4.3 13l2.2-1.8" />
      {mode === 'repeat-one' && <path d="M8 6.6v3" />}
    </svg>
  );
}

function IconBtn({
  onClick,
  title,
  on,
  children,
}: {
  onClick?: () => void;
  title: string;
  on?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className={[
        'flex size-11 items-center justify-center rounded-full transition-colors hover:bg-surface-hover',
        on ? 'text-accent' : 'text-ink-2 hover:text-ink',
      ].join(' ')}
    >
      {children}
    </button>
  );
}

/** 音量。点开一个小竖条 —— 后端 settings 里没有 volume 键，这是纯本地偏好。 */
function VolumeBtn({ volume, setVolume }: { volume: number; setVolume: (v: number) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div ref={wrap} className="relative">
      <IconBtn title="音量" on={volume === 0} onClick={() => setOpen((v) => !v)}>
        <svg className="ico-xl" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 6h2l3-2.5v9L5 10H3z" />
          {volume > 0.05 && <path d="M10.5 6.2a2.6 2.6 0 0 1 0 3.6" />}
          {volume > 0.6 && <path d="M12.2 4.6a5 5 0 0 1 0 6.8" />}
          {volume <= 0.05 && <path d="M11 6.5 14 10M14 6.5 11 10" />}
        </svg>
      </IconBtn>

      {open && (
        <div className="absolute bottom-[46px] left-1/2 z-20 flex h-[122px] w-11 -translate-x-1/2 flex-col items-center rounded-lg border border-line bg-[#0a0a0eb8] py-2 backdrop-blur-xl">
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => setVolume(Number(e.target.value))}
            style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
            className="h-[82px] accent-accent"
          />
          <span className="mt-1 text-micro text-ink-3 tabular-nums">{Math.round(volume * 100)}</span>
        </div>
      )}
    </div>
  );
}

export default function NowPage() {
  const p = usePlayer();
  /**
   * 窄屏（<900px）下封面和歌词**不能同时铺开** —— 竖着堆要滚很久，
   * 而且封面巨大、歌词只剩一条缝。所以窄屏只显示一栏，顶上给个切换。
   * 桌面两栏并排，这个状态不起作用。
   */
  const [pane, setPane] = useState<'cover' | 'lyrics'>('cover');
  const [queueOpen, setQueueOpen] = useState(false);
  const songId = p.song?.id;
  const load = useCallback(
    () => (songId ? api.library.song(songId) : Promise.resolve(null)),
    [songId],
  );
  const { data } = useAsync<{ song: SongWithLyrics } | null>(load, [songId]);

  // 收起飞出：优先回上一页，带动画（见 lib/use-overlay-close.ts）
  // 2026-11-06：去掉进场 / 退场动画（用户：「进入歌曲播放详情页面那个过渡动画也先去掉」）。
  // 和设置页同一个处理：连那 180ms 的退场等待一起去掉，点了就换页。
  const { close: back } = useOverlayClose('/', 0);

  // Esc 关闭。用共用 hook，别自己写监听 —— 理由见 use-overlay-close.ts
  // （自写监听会让「页内开着弹窗时按 Esc」把整页也关掉）。
  useEscapeToClose(back);

  /**
   * 歌词行。优先用**同步歌词**（SYLT）；没有就看看普通歌词里是不是本来就带着
   * LRC 时间轴 —— 下载器（QQ / 酷我）就是这种：把 LRC 当纯文本写进 USLT，实测
   * 本项目的库全是这样。两样都没有，才退回「按进度等比猜行」。
   *
   * 后一步看着像在「猜」，但它是在**解读已有的内容**，不是凭空造数据 ——
   * 引擎层已经不再把两个歌词字段互相派生了。
   */
  const lines = useMemo<LyricLine[]>(() => {
    const song = data?.song;
    const timed = parseLrc(song?.timed_lyrics ?? '');
    if (timed.length > 0) return timed;
    const plain = parseLrc(song?.lyrics ?? '');
    if (plain.length > 0) return plain;
    // 确实没有时间轴：按行铺开，后面用播放进度等比推当前行
    return (song?.lyrics ?? '')
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean)
      .map((text) => ({ ms: -1, text }));
  }, [data]);

  /**
   * 当前行。
   *
   * 有时间轴就用**真同步**（取最后一个 `ms <= 当前进度` 的行）；
   * 没有时间轴才退回「按播放进度等比推」—— 那是近似，不是同步。
   * （旧注释说「库里的歌词全是裸文本」，那是因为读取层把时间轴剥掉了。）
   */
  const activeLine = (() => {
    if (lines.length === 0) return -1;
    if ((lines[0]?.ms ?? -1) >= 0) {
      let idx = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (!line || line.ms > p.positionMs) break;
        idx = i;
      }
      return p.positionMs > 0 ? idx : -1;
    }
    if (p.durationMs <= 0) return -1;
    return Math.min(lines.length - 1, Math.floor((p.positionMs / p.durationMs) * lines.length));
  })();
  const activeRef = useRef<HTMLButtonElement | null>(null);
  // 歌词自己的滚动容器。**只滚它**，见下面的 effect。
  const lyricsRef = useRef<HTMLDivElement | null>(null);

  /**
   * 把当前行滚到视口中间。
   *
   * ⚠️ 这里**不能用 `scrollIntoView`** —— 它会连同**所有可滚动祖先**一起滚，
   * 包括本页那个 `overflow-hidden` 的外层容器。后果是整页被顶上去一截
   * （实测 106px），连背景的压暗蒙层都被推走、底部漏出一条亮带。
   * 所以改成自己算 `scrollTop`，只动歌词框。
   */
  /** 把当前行滚到歌词框正中。抽出来是为了「换行时」和「手动滚走 2 秒后」共用。 */
  function centerActive() {
    const box = lyricsRef.current;
    const line = activeRef.current;
    if (!box || !line) return;
    const target = line.offsetTop - box.clientHeight / 2 + line.clientHeight / 2;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top: Math.max(0, target), behavior: reduce ? 'auto' : 'smooth' });
  }

  useEffect(() => {
    centerActive();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeLine]);

  /** 用户手动滚歌词后，停手 2 秒自动回到当前行（否则一滚走就再也跟不上）。 */
  const followTimer = useRef<number | null>(null);
  function onLyricsScroll() {
    if (followTimer.current) window.clearTimeout(followTimer.current);
    followTimer.current = window.setTimeout(() => centerActive(), 2000);
  }
  useEffect(() => () => {
    if (followTimer.current) window.clearTimeout(followTimer.current);
  }, []);

  const pct = p.durationMs > 0 ? Math.min(100, (p.positionMs / p.durationMs) * 100) : 0;

  return (
    /* 全屏浮层（对齐飞牛）：盖住侧边栏与顶栏，不换路由。
       没有进场 / 退场动画 —— 2026-11-06 用户让去掉，和设置页一致。 */
    <div data-overlay className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-canvas">
      {/* ── 背景：整幅封面重度模糊 + 径向暗角 + 底部收到纯色 ──
          参考 Navidrome / Feishin 那类自托管播放器的通用做法：背景取当前封面的颜色，
          但必须压到「只提供氛围、不抢内容」的程度。 */}
      {songId ? (
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <img
            src={api.library.coverUrl(songId)}
            alt=""
            aria-hidden
            className="absolute inset-0 size-full scale-[1.7] object-cover opacity-65 blur-[90px] saturate-[1.5]"
          />
          <div className="absolute inset-0 bg-[radial-gradient(110%_80%_at_50%_0%,rgba(8,8,10,.18),rgba(8,8,10,.88))]" />
          <div className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(9,9,11,.22)_0%,rgba(9,9,11,.70)_55%,var(--color-canvas)_100%)]" />
        </div>
      ) : (
        <div className="pointer-events-none absolute -inset-[120px] bg-[radial-gradient(60%_55%_at_28%_32%,rgba(255,255,255,.08)_0%,transparent_62%)] opacity-60 blur-[110px]" />
      )}

      {/* 顶栏：左收起，中间一个克制的「正在播放」，右关闭 */}
      <header className="relative z-10 flex h-14 shrink-0 items-center gap-3 px-5">
        <IconBtn title="收起" onClick={back}>
          <svg className="ico-lg" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
            <path d="M3.5 6 8 10.5 12.5 6" />
          </svg>
        </IconBtn>
        <span className="flex-1" />
        <span className="text-micro tracking-[.22em] text-ink-4 uppercase max-[640px]:hidden">正在播放</span>
        <span className="flex-1" />
        <IconBtn title="关闭" onClick={back}>
          <svg className="ico-xl" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </IconBtn>
      </header>

      {!p.song ? (
        <div className="relative z-10 grid flex-1 place-items-center px-6">
          <div className="text-center">
            <p className="text-section text-ink-2">还没有在放的歌</p>
            <p className="mt-1.5 text-nav text-ink-3">去音乐库随便点一首，这里会显示封面和歌词。</p>
            <Link
              to="/library"
              onClick={back}
              className="mt-5 inline-flex h-9 items-center rounded-md bg-accent-strong px-4 text-nav font-medium text-canvas transition-colors hover:brightness-95"
            >
              去音乐库
            </Link>
          </div>
        </div>
      ) : (
        <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-auto">
          {/* 窄屏的封面 / 歌词 切换 */}
          <div className="flex shrink-0 justify-center gap-0.5 self-center rounded-md bg-black/25 p-1 min-[901px]:hidden">
            {(['cover', 'lyrics'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setPane(k)}
                className={[
                  'rounded-sm px-4 py-1.5 text-nav transition-colors',
                  pane === k ? 'bg-surface text-ink' : 'text-ink-3',
                ].join(' ')}
              >
                {k === 'cover' ? '封面' : '歌词'}
              </button>
            ))}
          </div>

          <div className="mx-auto grid w-full max-w-[900px] flex-1 grid-cols-1 items-center gap-10 px-6 pt-6 pb-16 min-[901px]:grid-cols-[380px_470px] min-[901px]:justify-center min-[901px]:gap-12 min-[901px]:px-0 min-[901px]:pt-10 min-[901px]:pb-28">
            {/* ── 左：封面 + 标题 + 进度 + 控制 ── */}
            <div
              className={[
                'mx-auto flex w-full max-w-[400px] flex-col items-center',
                pane === 'cover' ? '' : 'max-[900px]:hidden',
              ].join(' ')}
            >
              {/* 封面后面垫一层同一张图的模糊拷贝，做出「发光」的舞台感 */}
              <div className="relative">
                <div
                  aria-hidden
                  className="absolute -inset-10 rounded-full bg-[radial-gradient(closest-side,rgba(255,255,255,.14),transparent)] blur-2xl"
                />
                <Cover
                  id={p.song.id}
                  className="relative size-[210px] shadow-[0_26px_70px_-18px_rgba(0,0,0,.95)] ring-1 ring-white/15 min-[901px]:size-[330px]"
                  rounded="rounded-2xl"
                  glyphClass="text-glyph"
                />
              </div>

              <div className="mt-6 w-full text-center">
                <h1 className="truncate text-[24px] leading-8 font-semibold tracking-[-.01em] min-[901px]:text-[26px]">
                  {p.song.title ?? '（无标题）'}
                </h1>
                <p className="mt-1 truncate text-nav text-ink-3">
                  {[p.song.artists ?? '（未知歌手）', p.song.album].filter(Boolean).join(' · ')}
                </p>
                <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
                  {p.song.format && (
                    <span className="rounded-sm bg-white/8 px-1.5 py-px text-micro tracking-[.12em] text-ink-3 uppercase">
                      {p.song.format}
                    </span>
                  )}
                  {p.song.year && (
                    <span className="text-cap text-ink-4 tabular-nums">{p.song.year}</span>
                  )}
                  {p.song.duration_ms ? (
                    <span className="text-cap text-ink-4 tabular-nums">{clock(p.song.duration_ms)}</span>
                  ) : null}
                </div>
              </div>

              {/* 进度：悬停才出滑块，静止时是一条干净的细线 */}
              <div className="mt-5 w-full">
                <div
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    p.seek(((e.clientX - r.left) / r.width) * p.durationMs);
                  }}
                  className="group/sl relative cursor-pointer py-2"
                >
                  <div className="h-[3px] rounded-full bg-white/18 transition-all group-hover/sl:h-1.5">
                    <i className="block h-full rounded-full bg-ink" style={{ width: pct + '%' }} />
                  </div>
                  <b
                    className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white opacity-0 shadow-[0_1px_6px_#000a] transition-opacity group-hover/sl:opacity-100"
                    style={{ left: pct + '%' }}
                  />
                </div>
                <div className="mt-0.5 flex justify-between text-cap text-ink-3 tabular-nums">
                  <span>{clock(p.positionMs)}</span>
                  <span>{clock(p.durationMs)}</span>
                </div>
              </div>

              {/* 控制排：居中，播放键是唯一的大圆 */}
              <div className="mt-2.5 flex items-center justify-center gap-1.5">
                <IconBtn onClick={p.cycleMode} title={MODE_LABEL[p.queue.mode]} on={p.queue.mode !== 'order'}>
                  <ModeIcon mode={p.queue.mode} />
                </IconBtn>
                <IconBtn onClick={p.prev} title="上一首">
                  <svg className="ico-xl" viewBox="0 0 16 16" fill="currentColor">
                    <path d="M12.5 4v8l-6-4z" /><path d="M3.5 4h1.2v8H3.5z" />
                  </svg>
                </IconBtn>
                <button
                  type="button"
                  onClick={p.toggle}
                  title={p.playing ? '暂停' : '播放'}
                  aria-label={p.playing ? '暂停' : '播放'}
                  className="mx-3 flex size-[72px] items-center justify-center rounded-full bg-ink text-canvas shadow-[0_14px_38px_-8px_rgba(0,0,0,.85)] transition-transform hover:scale-[1.04] active:scale-95"
                >
                  {p.playing ? (
                    <svg className="ico-xl" viewBox="0 0 16 16" fill="currentColor">
                      <path d="M5 3.5h2.4v9H5zM8.6 3.5H11v9H8.6z" />
                    </svg>
                  ) : (
                    <svg className="ico-xl" viewBox="0 0 16 16" fill="currentColor">
                      <path d="M5 3.5v9L13 8z" />
                    </svg>
                  )}
                </button>
                <IconBtn onClick={p.next} title="下一首">
                  <svg className="ico-xl" viewBox="0 0 16 16" fill="currentColor">
                    <path d="M3.5 4v8l6-4z" /><path d="M11.3 4h1.2v8h-1.2z" />
                  </svg>
                </IconBtn>
                <VolumeBtn volume={p.volume} setVolume={p.setVolume} />
                {p.queueSongs.length > 0 && (
                  <div className="relative">

                    <button
                      type="button"
                      onClick={() => setQueueOpen((v) => !v)}
                      title="播放队列"
                      aria-label="播放队列"
                      className={[
                        'relative ml-1 flex size-11 items-center justify-center rounded-md transition-colors',
                        queueOpen
                          ? 'bg-surface-press text-ink'
                          : 'text-ink-3 hover:bg-surface-hover hover:text-ink',
                      ].join(' ')}
                    >
                      <svg className="ico-xl" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
                        <path d="M2 4.5h12M2 8h12M2 11.5h7" />
                        <circle cx="12.4" cy="11.5" r="1.7" fill="currentColor" stroke="none" />
                      </svg>
                      <span className="absolute -top-1 -right-1 rounded-full bg-ink px-1 text-[10px] leading-4 font-medium text-canvas tabular-nums ring-2 ring-[#111113]">
                        {p.queueSongs.length}
                      </span>
                    </button>

                  {queueOpen && (
                <div className="absolute right-0 bottom-full z-30 mb-3 max-h-[min(56vh,420px)] w-[min(340px,calc(100vw-40px))] overflow-auto rounded-xl border border-line bg-panel/95 p-2 shadow-[0_18px_48px_#000a] backdrop-blur-xl">
                  <div className="flex items-center gap-2 px-2.5 py-1.5">
                    <b className="text-note font-normal text-ink-2">播放队列</b>
                    <span className="text-cap text-ink-4">{p.queueSongs.length}</span>
                    <span className="flex-1" />
                    <button
                      type="button"
                      onClick={() => setQueueOpen(false)}
                      title="关闭队列"
                      aria-label="关闭队列"
                      className="flex size-6 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
                    >
                      <svg className="ico-xs" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
                        <path d="M4 4l8 8M12 4l-8 8" />
                      </svg>
                    </button>
                  </div>
                  {p.queueSongs.map((s, i) => (
                    <button
                      type="button"
                      key={s.id + '-' + i}
                      onClick={() => p.jumpToQueueIndex(i)}
                      className={[
                        'flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-surface',
                        p.song?.id === s.id ? 'bg-surface' : '',
                      ].join(' ')}
                    >
                      <span className="w-4 shrink-0 text-center text-cap text-ink-4 tabular-nums">
                        {p.song?.id === s.id ? '▶' : i + 1}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={['block overflow-hidden text-nav text-ellipsis whitespace-nowrap', p.song?.id === s.id ? 'text-ink' : 'text-ink-2'].join(' ')}>
                          {s.title ?? '（无标题）'}
                        </span>
                        <span className="block overflow-hidden text-cap text-ellipsis whitespace-nowrap text-ink-3">
                          {s.artists ?? '（未知歌手）'}
                        </span>
                      </span>
                      <span className="shrink-0 text-cap text-ink-3 tabular-nums">
                        {clock(s.duration_ms ?? 0)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
                  </div>
                )}
              </div>
            </div>

            {/* ── 右：歌词。点一行可以跳到那一句（很多播放器都这么做） ── */}
            <div
              className={[
                'flex min-h-0 w-full flex-col min-[901px]:h-[62vh] min-[901px]:justify-center',
                pane === 'lyrics' ? '' : 'max-[900px]:hidden',
              ].join(' ')}
            >
              <div
                ref={lyricsRef}
                onScroll={onLyricsScroll}
                className="min-h-0 flex-1 overflow-auto pr-4 [mask-image:linear-gradient(to_bottom,transparent_0%,transparent_2%,black_26%,black_74%,transparent_98%,transparent_100%)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {lines.length === 0 ? (
                  <p className="text-nav text-ink-3">这首歌没有内嵌歌词。</p>
                ) : (
                  <>
                    {/* 上下垫半屏空白：第一句 / 最后一句也能滚到正中，
                        否则开头的当前行会贴在渐隐区里被压暗。 */}
                    <div className="h-[8%] shrink-0" aria-hidden />
                    {lines.map((line, i) => (
                    <button
                      key={i}
                      type="button"
                      ref={i === activeLine ? activeRef : undefined}
                      onClick={() => {
                        p.seek(line.ms);
                      }}
                      className={[
                        'mx-auto block w-fit origin-left py-1.5 text-left transition-all duration-300',
                        i === activeLine
                          ? 'scale-[1.06] text-[26px] leading-10 font-semibold text-ink'
                          : 'text-[17px] leading-8 text-ink-3 hover:text-ink-2',
                      ].join(' ')}
                    >
                      {line.text || '♪'}
                    </button>
                    ))}
                    <div className="h-[46%] shrink-0" aria-hidden />
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}


    </div>
  );
}
