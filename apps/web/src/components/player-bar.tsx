import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PlayMode, Song } from '@music-robot/core';
import { Link } from 'react-router';
import Cover from '@/components/cover.tsx';
import { usePlayer } from '@/lib/player.tsx';

/** 毫秒 → `1:12`。 */
function clock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const total = Math.floor(ms / 1000);
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}

const MODE_LABEL: Record<PlayMode, string> = {
  order: '顺序播放',
  shuffle: '随机播放',
  'repeat-all': '列表循环',
  'repeat-one': '单曲循环',
};

function ModeIcon({ mode }: { mode: PlayMode }) {
  if (mode === 'order') {
    // 以前这里是**三条横线** —— 和右边的「播放队列」图标几乎一样，两个按钮长得像同一个东西
    // （用户 2026-11-05：「重复的图标处理下」）。顺序播放改成前进箭头，一眼能分开。
    return (
      <svg className="ico-md" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
        <path d="M2.5 8h10" />
        <path d="M9.2 4.8 12.5 8l-3.3 3.2" />
      </svg>
    );
  }
  if (mode === 'shuffle') {
    return (
      <svg className="ico-md" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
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

/** 拖到的位置（相对 `main` 的左上角）。null = 没拖过，停在默认的底部居中。 */
const POS_KEY = 'music-robot.player.pos.v1';
/** 收起（只剩一颗唱片 + 展开箭头）。 */
const SMALL_KEY = 'music-robot.player.small.v1';

/**
 * 手机档判定（<900，和全站的 `min-[901px]` 断点同一个数）。
 *
 * 这一档播放条**固定贴底**：不能拖（拖了也没地方放）、不能收成一圈（64px 的圆
 * 在手机上比整条更难按）。用 matchMedia 而不是 innerWidth 一次性读 —— 横竖屏
 * 转过来要立刻回到「展开 + 贴底」。
 */
function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches,
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    const onChange = () => setMobile(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return mobile;
}
/** 离边缘至少留 6px：贴边之后鼠标就抓不住它了。 */
const EDGE = 6;
/** 松手时离默认位置多近就吸附回默认 —— 拖歪了也能一下还原。 */
const SNAP = 64;
/** 默认位置离底边多远（与 class 里的 `bottom-[18px]` 对应）。 */
const DOCK_BOTTOM = 18;

interface Pos {
  x: number;
  y: number;
}

interface DragState {
  pointerX: number;
  pointerY: number;
  startX: number;
  startY: number;
  width: number;
  height: number;
  boxWidth: number;
  boxHeight: number;
  moved: boolean;
  lastX: number;
  lastY: number;
}

/**
 * 拖拽坐标的参照系。
 *
 * 这条现在 portal 到 body、position: fixed —— 它**没有 offsetParent**，
 * 所以不能用 offsetParent 量边界（会直接 return，表现为「拖不动」）。
 * 固定定位时参照系就是视口。
 */
function dragFrame(el: HTMLElement | null) {
  const parent = el?.offsetParent as HTMLElement | null;
  if (parent) return parent.getBoundingClientRect();
  return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
}

function readPos(): Pos | null {
  try {
    const raw = localStorage.getItem(POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<Pos>;
    if (typeof p.x !== 'number' || typeof p.y !== 'number') return null;
    return { x: p.x, y: p.y };
  } catch {
    return null;
  }
}

function readSmall(): boolean {
  try {
    return localStorage.getItem(SMALL_KEY) === '1';
  } catch {
    return false;
  }
}

function save(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* 隐私模式 / 配额满：记不住位置不影响听歌 */
  }
}

/**
 * 底部**悬浮**播放条（不是贴底固定）—— 见 docs/design.md §7.4。
 *
 * 2026-11-06 加了两件事（用户：「可以拖动、也可以收起来变很小那种」）：
 *
 * 1. **可拖动**：整条能拖到任何地方，位置记在 localStorage。从封面 / 歌名上拖也算
 *    （它们是通往「正在播放」的链接 —— 按住不动是点击，拖起来是拖）。按钮和进度条
 *    不参与拖动（它们自己有动作）。松手时如果离默认位置很近，**吸附回默认**，
 *    省得拖歪了几个像素就再也摆不正。
 * 2. **可收起**：只剩一颗 52px 圆唱片（点它播放/暂停，播起来就转）+ 一颗右向小箭头。
 *    唱片也能拖、也能吸回默认。
 *
 * 尺寸沿用：展开 72px 高 / 最宽 720px，收起来 48px 高。⚠️ 各页面底部留白按 130px 算的
 * （见 page.tsx），改成更矮的条也别把留白收掉，否则最后一行会被盖住。
 */
export default function PlayerBar() {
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
  // 播放队列抽屉。挂在这一条里而不是全局：它属于播放器，不属于页面。
  const [queueOpen, setQueueOpen] = useState(false);
  const [pos, setPos] = useState<Pos | null>(readPos);
  const [smallRaw, setSmall] = useState(readSmall);
  /**
   * 手机档（<900）**固定贴在底部**：不能拖、不能收成一圈（用户 2026-11-06）。
   * 所以这里用派生值而不是再存一份 state —— 横竖屏切换时它自己就回到「展开 + 贴底」。
   */
  const mobile = useIsMobile();
  const small = smallRaw && !mobile;
  const pos2 = mobile ? null : pos;
  const [dragging, setDragging] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  /** 刚拖过：下一次 click 要吞掉（否则从封面上拖完会顺带跳到 /now）。 */
  const draggedRef = useRef(false);

  // 位置与「收起」状态都记住，下次打开还是你摆的那个样子
  useEffect(() => {
    save(POS_KEY, pos ? JSON.stringify(pos) : null);
  }, [pos]);
  useEffect(() => {
    save(SMALL_KEY, small ? '1' : null);
  }, [small]);

  // 视口变小 / 收起之后，把位置夹回可视区（否则会有一半在屏幕外）
  useEffect(() => {
    if (!pos) return;
    const clamp = () => {
      const el = boxRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const pr = dragFrame(el);
      const x = Math.min(Math.max(r.left - pr.left, EDGE), Math.max(EDGE, pr.width - r.width - EDGE));
      const y = Math.min(Math.max(r.top - pr.top, EDGE), Math.max(EDGE, pr.height - r.height - EDGE));
      if (Math.abs(x - pos.x) > 0.5 || Math.abs(y - pos.y) > 0.5) setPos({ x, y });
    };
    clamp();
    window.addEventListener('resize', clamp);
    return () => window.removeEventListener('resize', clamp);
  }, [pos, small]);

  if (!song) return null;

  const pct = durationMs > 0 ? Math.min(100, (positionMs / durationMs) * 100) : 0;

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (mobile) return;
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    // 按钮自己有动作；进度条要能点着跳转（`data-no-drag`）。链接**允许**拖；
    // 标了 `data-drag` 的按钮也允许（收起后的唱片：点=播放，拖=挪位置）。
    if (target.closest('button:not([data-drag]), [data-no-drag]')) return;
    const el = boxRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pr = dragFrame(el);
    dragRef.current = {
      pointerX: e.clientX,
      pointerY: e.clientY,
      startX: r.left - pr.left,
      startY: r.top - pr.top,
      width: r.width,
      height: r.height,
      boxWidth: pr.width,
      boxHeight: pr.height,
      moved: false,
      lastX: r.left - pr.left,
      lastY: r.top - pr.top,
    };
    draggedRef.current = false;
    // ⚠️ **先不抓指针**：pointerdown 就 capture 的话，pointerup 的目标会变成这一条，
    // 浏览器随之把 click 派给共同祖先 —— 封面 / 歌名上的链接就再也点不动了。
    // 等真的移动超过 4px 再抓（见 onPointerMove）。
    setDragging(true);
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.pointerX;
    const dy = e.clientY - d.pointerY;
    // 4px 以内不算拖 —— 否则「点封面进正在播放」会变成一次 1px 的位移
    if (!d.moved) {
      if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      d.moved = true;
      // 真的开始拖了才抓指针：这样鼠标移出条子也能继续拖，而单击仍然是单击
      boxRef.current?.setPointerCapture(e.pointerId);
    }
    const x = Math.min(Math.max(d.startX + dx, EDGE), Math.max(EDGE, d.boxWidth - d.width - EDGE));
    const y = Math.min(Math.max(d.startY + dy, EDGE), Math.max(EDGE, d.boxHeight - d.height - EDGE));
    d.lastX = x;
    d.lastY = y;
    setPos({ x, y });
  }

  function endDrag() {
    const d = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!d || !d.moved) return;
    draggedRef.current = true;
    // 离默认位置很近 → 吸附回去（默认 = 水平居中 + 距底 18px）
    const dockX = (d.boxWidth - d.width) / 2;
    const dockY = d.boxHeight - DOCK_BOTTOM - d.height;
    if (Math.abs(d.lastX - dockX) < SNAP && Math.abs(d.lastY - dockY) < SNAP) setPos(null);
  }

  const boxClass = [
    // fixed（不是 absolute）：这条要能在整个视口里拖，包括侧边栏上面。
    // 之前挂在内容列里 absolute，被左栏挡住，拖到左边就停住了。
    'group fixed z-40 flex items-center touch-none select-none',
    mobile ? 'cursor-default' : dragging ? 'cursor-grabbing' : 'cursor-grab',
    // 整条是拖拽区，但里面的按钮/链接仍然是「可点」—— 不然鼠标停在播放键上
    // 也会显示抓手，看着像不该点。
    '[&_button]:cursor-pointer [&_a]:cursor-pointer',
    pos2 ? '' : 'left-1/2 -translate-x-1/2',
    // 悬停长出来的 40px 是往**右**长的：条子居中，所以补回一半位移，左边缘不动
    // ⚠️ 用 `hover:` 而不是 `group-hover:` —— 这一条**自己就是那个 group**，
    // `group-hover` 的规则是「.group:hover 的**后代**」，挂在自己身上永远不匹配。
    pos2 ? '' : 'min-[901px]:hover:translate-x-[calc(-50%+20px)]',
    // 展开 ⇄ 收起要**动**起来（用户 2026-11-06）。⚠️ 只过渡几何属性：
    // 加 `transition-all` 会把拖动时的 left/top 也一起过渡，变成拖不动的水滴。
    // transform 也要过渡：悬停长宽时用 translate 把左边缘钉住，不一起过渡就会跳一下
    'transition-[width,height,border-radius,padding,gap,transform] duration-200 ease-out',
    // 收起态没有外壳：就是一张唱片（用户：「收起来的时候就是一个圆圈就行了」）。
    // **尺寸两种状态都写死**，否则 width 从 auto 到固定值没法过渡。
    small
      ? 'bottom-[18px] h-16 w-16 justify-center gap-0'
      : [
          // 2026-11-06：**两行** —— 上面一行是封面/歌名/控件，下面一行是整条进度。
          // 进度不再横着抢宽度，所以整条能从 760 收到 600。
          // 宽度按**内容**量出来（封面 48 + 标题 120 + 五个 40 的控件 + 间距 + px-4），
          // 不再留一截空尾巴 —— 用户 2026-11-06 圈出来的就是右边那段死区。
          'bottom-[18px] h-[96px] w-[min(466px,calc(100%-56px))] rounded-2xl border border-line px-4 py-3',
          // 悬停时 +40：给右边那颗收起钮腾一格（用户 2026-11-06：「hover 上去的是增加
          // 一点右边的长度嘛」）。<900 的条子本来就是满宽，不再长。
          'min-[901px]:hover:w-[min(506px,calc(100%-56px))]',
          'bg-glass shadow-[0_8px_32px_rgba(0,0,0,.42)] backdrop-blur-[18px] backdrop-saturate-150',
          'max-[900px]:bottom-3 max-[900px]:h-[88px] max-[900px]:w-[calc(100%-24px)] max-[900px]:px-3',
          // <640 没有进度那一行，条子跟着矮回来
          'max-[640px]:h-16',
        ].join(' '),
  ].join(' ');

  return createPortal(
    <div
      ref={boxRef}
      title={small ? song.title ?? '正在播放' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      // 链接和图片默认是 HTML5 可拖的：从封面上按下去会开始「拖链接」，
      // 指针事件随即被 cancel —— 表现就是「拖不动，一松手还跳到了正在播放」
      onDragStart={(e) => e.preventDefault()}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClickCapture={(e) => {
        // 拖完那一下的 click 不能当点击用
        if (draggedRef.current) {
          draggedRef.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      style={pos2 ? { left: pos2.x, top: pos2.y, bottom: 'auto' } : undefined}
      className={boxClass}
    >
      {/* key 一换就重放淡入：外壳的宽高在过渡，内容硬切会闪一下 */}
      <div
        key={small ? 'small' : 'full'}
        className={[
          'anim-bar flex min-w-0 flex-1 items-center',
          small ? 'justify-center' : '',
        ].join(' ')}
      >
      {small ? (
        <SmallBar song={song} playing={playing} toggle={toggle} onExpand={() => setSmall(false)} />
      ) : (
        <>
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-2">
        <FullBar
          song={song}
          playing={playing}
          pct={pct}
          positionMs={positionMs}
          durationMs={durationMs}
          toggle={toggle}
          next={next}
          prev={prev}
          seek={seek}
          cycleMode={cycleMode}
          mode={queue.mode}
          queueOpen={queueOpen}
          setQueueOpen={setQueueOpen}
          queueSongs={queueSongs}
          currentId={song.id}
          onPick={(i) => {
            playList(queueSongs, i);
            setQueueOpen(false);
          }}
        />
        </div>

        </>
      )}

      {/*
        收起：鼠标进来时**条子往右长 40px**，这一格是那 40px（用户 2026-11-06：
        「hover 上去的是增加一点右边的长度嘛」）。
        宽度从 0 涨到 40、配 overflow-hidden 把它卷出来；条子和它同时过渡，所以左列
        （两行内容）的宽度**始终不变** —— 用户接着提的「下面的进度条不用跟着变长」
        就是靠这个：进度行在左列里，左列不被拉宽，它就不动。
      */}
      {/* ⚠️ 槽的缓动必须和条子那条 `transition-[width…] duration-200 ease-out` 一模一样：
          两边曲线不同的话，每一帧「条宽 - 槽宽」都在变，左列（含进度行）就会抖。 */}
      {!small && (
        <div className="hidden w-0 shrink-0 items-center justify-center overflow-hidden transition-[width] duration-200 ease-out group-hover:w-10 min-[901px]:flex">
          <button
            type="button"
            onClick={() => setSmall(true)}
            title="收起播放条"
            aria-label="收起播放条"
            className="flex size-10 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink focus-visible:text-ink"
          >
            <svg className="ico-md" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M10 3.5 5.5 8 10 12.5" />
            </svg>
          </button>
        </div>
      )}
      </div>
    </div>,
    document.body,
  );
}

/** 展开态的整条：封面 / 歌名 → 上一首 → 播放 → 下一首 → 进度 → 模式 → 队列 → 收起。 */
function FullBar({
  song,
  playing,
  pct,
  positionMs,
  durationMs,
  toggle,
  next,
  prev,
  seek,
  cycleMode,
  mode,
  queueOpen,
  setQueueOpen,
  queueSongs,
  currentId,
  onPick,
}: {
  song: Song;
  playing: boolean;
  pct: number;
  positionMs: number;
  durationMs: number;
  toggle: () => void;
  next: () => void;
  prev: () => void;
  seek: (ms: number) => void;
  cycleMode: () => void;
  mode: PlayMode;
  queueOpen: boolean;
  setQueueOpen: (updater: (v: boolean) => boolean) => void;
  queueSongs: Song[];
  currentId: number;
  onPick: (index: number) => void;
}) {
  // 进度条拖动中（按下 → 移动 → 松开）。用 ref：它不参与渲染。
  const seekingRef = useRef(false);

  /** 把指针横坐标换算成进度。轨道 12px 高、视觉 3px，两者共用同一个 rect。 */
  function seekAt(el: HTMLElement, clientX: number) {
    if (durationMs <= 0) return;
    const r = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    seek(ratio * durationMs);
  }

  return (
    <>
      <div className="flex w-full min-w-0 items-center gap-2">
      {/* 点封面 / 歌名进「正在播放」详情页。这是各家播放器的通行手势。
          以前这里**一个入口都没有**，/now 只能手敲地址栏（用户 2026-10-02 反馈）。
          外面那层的 gap 是 14px，所以这里也补一份同样的 gap，视觉上跟原来一样。 */}
      <Link
        to="/now"
        title="正在播放"
        draggable={false}
        className="group flex shrink-0 cursor-pointer items-center gap-4 max-[900px]:min-w-0 max-[900px]:flex-1 max-[900px]:gap-2.5"
      >
        {/* 真封面。没内嵌封面的歌由 Cover 自己退回 ♪ 占位。 */}
        <Cover
          id={song.id}
          className="size-12 shrink-0 transition-colors group-hover:brightness-110 max-[900px]:size-9"
          rounded="rounded-md"
          glyphClass="text-sm"
        />
        <div className="w-[120px] min-w-0 shrink-0 max-[900px]:w-auto max-[900px]:flex-1">
          <div className="overflow-hidden text-lead font-medium text-ellipsis whitespace-nowrap">
            {song.title ?? '（无标题）'}
          </div>
          <div className="overflow-hidden text-note leading-5 text-ellipsis whitespace-nowrap text-ink-3">
            {song.artists ?? '（未知歌手）'}
          </div>
        </div>
      </Link>

      <button
        onClick={prev}
        title="上一首"
        className="flex size-[40px] shrink-0 items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink max-[900px]:size-[32px]"
      >
        <svg className="ico-lg" viewBox="0 0 16 16" fill="currentColor">
          <path d="M12.5 4v8l-6-4z" />
          <path d="M3.5 4h1.2v8H3.5z" />
        </svg>
      </button>

      <button
        onClick={toggle}
        title={playing ? '暂停' : '播放'}
        className="flex size-[48px] shrink-0 items-center justify-center rounded-full bg-ink text-canvas transition-transform hover:scale-105 max-[900px]:size-[38px]"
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
        className="flex size-[40px] shrink-0 items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink max-[900px]:size-[32px]"
      >
        <svg className="ico-lg" viewBox="0 0 16 16" fill="currentColor">
          <path d="M3.5 4v8l6-4z" />
          <path d="M11.3 4h1.2v8h-1.2z" />
        </svg>
      </button>

      <button
        onClick={cycleMode}
        title={MODE_LABEL[mode]}
        className={[
          'hidden size-[40px] shrink-0 items-center justify-center rounded-full transition-colors hover:bg-surface-hover min-[901px]:flex',
          mode === 'order' ? 'text-ink-2' : 'text-accent',
        ].join(' ')}
      >
        <ModeIcon mode={mode} />
      </button>

      {/* 队列抽屉的开关。窄屏隐藏（空间不够，展开的是全屏播放页）。 */}
      <button
        type="button"
        onClick={() => setQueueOpen((v) => !v)}
        title="播放队列"
        aria-label="播放队列"
        aria-expanded={queueOpen}
        className={[
          'hidden size-[40px] shrink-0 items-center justify-center rounded-full transition-colors hover:bg-surface-hover min-[901px]:flex',
          queueOpen ? 'bg-surface text-ink' : 'text-ink-2',
        ].join(' ')}
      >
        {/* 「播放队列」：三横线 + 左边一个播放三角。以前只有三横线，和「顺序播放」
            那个按钮几乎一模一样 —— 两个图标长得像同一个东西。 */}
        <svg className="ico-md" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M6.4 4h7.6M6.4 8h7.6M6.4 12h7.6" />
          <path d="M1.8 5.3v5.4L5.2 8z" fill="currentColor" stroke="none" />
        </svg>
      </button>

      </div>

      {/* <640 的条子上进度条只剩几像素、既看不清也拖不准 —— 全屏播放页有完整的一套 */}
      <div className="flex w-full min-w-0 items-center gap-2 max-[640px]:hidden">
        <span className="shrink-0 text-note text-ink-3 tabular-nums">
          {clock(positionMs)}
        </span>
        {/* data-no-drag：进度条上按下是「跳到这儿 / 拖着走」，不是「拖播放条」。
            轨道做成 12px 的透明命中区，视觉上仍然是 3px —— 3px 太细，按不准。 */}
        <div
          data-no-drag
          className="group relative flex h-3 min-w-0 flex-1 cursor-pointer items-center"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            seekingRef.current = true;
            seekAt(e.currentTarget, e.clientX);
          }}
          onPointerMove={(e) => {
            if (seekingRef.current) seekAt(e.currentTarget, e.clientX);
          }}
          onPointerUp={(e) => {
            seekingRef.current = false;
            e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={() => {
            seekingRef.current = false;
          }}
        >
          <div className="h-[3px] w-full rounded-full bg-white/15">
            <i
              className="block h-full rounded-full bg-accent"
              style={{ width: pct + '%' }}
            />
          </div>
          {/* 悬停时才露出的小圆点：不做成常驻 —— 一根安静的三像素线更耐看 */}
          <span
            className="pointer-events-none absolute size-2 -translate-x-1/2 rounded-full bg-ink opacity-0 transition-opacity group-hover:opacity-100"
            style={{ left: pct + '%' }}
          />
        </div>
        <span className="shrink-0 text-note text-ink-3 tabular-nums max-[900px]:hidden">
          {clock(durationMs)}
        </span>
      </div>

      {queueOpen && (
        <div className="absolute right-2 bottom-[calc(100%+10px)] z-20 w-[320px] rounded-xl border border-line bg-float p-2 shadow-[0_16px_48px_#000a]">
          <div className="flex items-baseline gap-2 px-2 pt-1 pb-2 text-cap text-ink-4">
            <span>播放队列</span>
            <span className="flex-1" />
            <span>{queueSongs.length} 首</span>
          </div>
          <ul className="max-h-[46vh] overflow-auto">
            {queueSongs.map((s, i) => {
              const current = s.id === currentId;
              return (
                <li key={s.id + '-' + i}>
                  <button
                    type="button"
                    onClick={() => onPick(i)}
                    className={[
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-hover',
                      current ? 'text-accent' : 'text-ink-2',
                    ].join(' ')}
                  >
                    <span className="w-5 shrink-0 text-center text-cap text-ink-4 tabular-nums">
                      {current ? '▶' : i + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-nav">{s.title ?? '（无标题）'}</span>
                      <span className="block truncate text-micro text-ink-4">{s.artists ?? '（未知歌手）'}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}

/**
 * 收起后的样子：**一颗圆唱片 + 一颗小箭头**。
 *
 * 用户 2026-11-06：「收起来的时候就是一个圆圈就行了，播放按钮就是那个歌曲的图片，
 * 播放的时候就旋转；然后这个箭头用左右方向的，上下太奇怪了。」
 *
 * - 点唱片 = 播放 / 暂停（不再单独放一颗白色播放键）；
 * - 播放时封面匀速转（`anim-disc`，9 秒一圈），暂停用 `animation-play-state` 停住，
 *   角度不回到 0；
 * - 暂停态中间压一层暗底 + 播放三角（否则一颗唱片看不出能点）；播放态只在悬停时
 *   露出暂停键 —— 转起来本身就是「正在放」的信号；
 * - 认歌靠封面，所以不留歌名。要歌名就展开。
 */
function SmallBar({
  song,
  playing,
  toggle,
  onExpand,
}: {
  song: Song;
  playing: boolean;
  toggle: () => void;
  onExpand: () => void;
}) {
  return (
    <>
      <button
        type="button"
        // 允许从唱片上拖：点 = 播放/暂停，按住拖 = 挪位置（见 onPointerDown 的排除表）
        data-drag
        onClick={toggle}
        title={playing ? '暂停' : '播放'}
        aria-label={playing ? '暂停' : '播放'}
        className="group/disc relative block size-16 shrink-0 overflow-hidden rounded-full border border-line shadow-[0_8px_24px_rgba(0,0,0,.45)]"
      >
        <span
          className="anim-disc block size-full"
          style={{ animationPlayState: playing ? 'running' : 'paused' }}
        >
          <Cover id={song.id} className="size-full" rounded="rounded-full" glyphClass="text-sm" />
        </span>
        <span
          className={[
            'absolute inset-0 flex items-center justify-center bg-black/45 text-white transition-opacity',
            playing ? 'opacity-0 group-hover/disc:opacity-100' : 'opacity-100',
          ].join(' ')}
        >
          {/* 64px 的唱片上，播放/暂停要够大才按得准也看得清（用户 2026-11-06：
              「收起来的时候播放暂停按钮再调大一点」）—— 21 → 28 */}
          {playing ? (
            <svg className="ico-xl" viewBox="0 0 16 16" fill="currentColor">
              <path d="M5 3.5h2.4v9H5zM8.6 3.5H11v9H8.6z" />
            </svg>
          ) : (
            <svg className="ico-xl translate-x-[1px]" viewBox="0 0 16 16" fill="currentColor">
              <path d="M5 3.5v9L13 8z" />
            </svg>
          )}
        </span>
      </button>
      {/*
        展开箭头做成**贴着唱片右下角的一颗小圆钮**，而且**平时不出现**。
        之前它是一颗悬在唱片右边的裸箭头 —— 用户 2026-11-06：「这个箭头有点突兀」。
        现在：静止时光秃秃一张唱片（就是他最初要的「就是一个圆圈」），鼠标进来才
        从唱片边缘探出来一颗带底色的圆钮；触屏（hover:none）没有「进来」这个动作，
        所以那种设备上一直显示。
      */}
      <button
        type="button"
        onClick={onExpand}
        title="展开播放条"
        aria-label="展开播放条"
        className={[
          'absolute top-1/2 -right-3 z-10 flex size-6 -translate-y-1/2 translate-x-1 items-center justify-center',
          'rounded-full border border-line bg-float text-ink-3 shadow-[0_2px_10px_rgba(0,0,0,.5)]',
          'opacity-0 transition-all duration-150 hover:text-ink',
          'group-hover:translate-x-0 group-hover:opacity-100',
          'focus-visible:translate-x-0 focus-visible:opacity-100',
          // 触屏设备没有 hover，箭头常驻
          '[@media(hover:none)]:translate-x-0 [@media(hover:none)]:opacity-100',
        ].join(' ')}
      >
        <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M6 3.5 10.5 8 6 12.5" />
        </svg>
      </button>
    </>
  );
}
