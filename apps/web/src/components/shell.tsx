import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import type { Playlist, Song } from '@music-robot/core';
import { MenuButton } from '@/components/menu.tsx';
import { Dialog } from '@/components/dialog.tsx';
import { useToast } from '@/components/toast.tsx';
import { ScrapeIndicator } from '@/components/scrape-indicator.tsx';
import Cover from '@/components/cover.tsx';
import { api } from '@/lib/client.ts';
import { usePlayer } from '@/lib/player.tsx';
import { messageOf, useSession } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 应用外壳：可收起侧边栏 + 常驻顶栏 + 内容区。
 *
 * 形态**对齐飞牛音乐**（2026-10-01 对着它的生产页面实测的尺寸）：
 *   · 侧边栏 **展开 216px / 收起 64px 图标导轨**，底部一颗「收起 / 展开」
 *   · 顶栏 **64px 常驻**：搜索胶囊 + 头像菜单（2026-11-04 从 76 收到 64 ——
 *     标题交给各页的 PageHeader，顶栏只需要一个搜索框）
 *   · 窄屏（<900px）侧边栏整个消失，藏进左上角汉堡按钮的抽屉
 *
 * 静默的秘密（docs/design.md §7.5）：选中态只是一层 8% 白底的圆角块，
 * **不用粗体、不用左侧色条、不用大字号** —— 那些才是「后台感」的来源。
 */

/**
 * 侧栏主导航。**5 项**：浏览（首页 / 音乐库 / 专辑 / 歌手）+ 我的（歌单）。
 *
 * 「收藏」不再占这一格（2026-11-04 界面改版）：它本质是「一个内置歌单」，
 * 放到歌单页顶部更符合心智。路由 `/favorites` 仍然在，从歌单页进去。
 *
 * ⚠️ **「音乐库」这四个字别改**：E2E（flow-01）按 `link[name=音乐库]` 定位它。
 */
const NAV: { to: string; label: string; d: string }[] = [
  { to: '/', label: '首页', d: 'M2.5 7 8 2.5 13.5 7v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z' },
  // 音乐库 = 层叠图标。**以前是两根竖条**（`M3 3.5h3.2v9H3zM9.8 3.5H13v9H9.8z`）——
  // 跟暂停键长得一模一样，用户 2026-10-02 反馈认错。
  { to: '/library', label: '音乐库', d: 'M8 2.4 14.2 5.8 8 9.2 1.8 5.8z M2.6 9.6 8 12.5l5.4-2.9' },
  { to: '/albums', label: '专辑', d: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 6.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2z' },
  { to: '/artists', label: '歌手', d: 'M8 2.8a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2zM3.2 13.4a4.9 4.9 0 0 1 9.6 0' },
];

/**
 * 视口低于这个宽度就**强制把侧边栏收成图标导轨**。
 *
 * 为什么是 1180：曲目表有约 853px 的最小宽度（单元格都是 `white-space: nowrap`），
 * 展开的侧边栏（229px + 左右 padding 40px）吃掉 269px。实测 1100px 时 ⋯ 列还
 * 勉强露着，到 1050px 就被挤出可视区了（用户 2026-10-02 截图反馈）。
 * 1180 留了约 80px 余量。收起后内容区多 165px，这个区间就装得下了。
 */
const AUTO_RAIL_MAX = 1180;

/** 视口是否窄到需要自动收起侧边栏。 */
function useNeedRail(): boolean {
  const [need, setNeed] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < AUTO_RAIL_MAX,
  );
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${AUTO_RAIL_MAX - 1}px)`);
    const sync = () => setNeed(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  return need;
}

/** 导航图标。尺寸走 `.ico-*`（值来自 `--icon-*`），不写死像素。 */
function Icon({
  d,
  size = 'sm',
  className = '',
}: {
  d: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`ico-${size} shrink-0 ${className}`}
    >
      <path d={d} />
    </svg>
  );
}

/**
 * 侧边栏本体。桌面常驻（`rail` 控制图标导轨），窄屏放在抽屉里 ——
 * **同一份，不抄两遍**（抽屉里永远传 `rail={false}`，图标导轨在窄屏没意义）。
 */
function SideNav({ rail, onNavigate }: { rail: boolean; onNavigate?: () => void }) {
  return (
    <>
      <Link
        to="/"
        onClick={onNavigate}
        title="music-robot"
        className={[
          'flex items-center pt-1 pb-4',
          rail ? 'justify-center' : 'gap-2 px-2',
        ].join(' ')}
      >
        <span className="flex size-[28px] shrink-0 items-center justify-center rounded-lg bg-accent-strong text-canvas">
          <svg className="ico-sm" viewBox="0 0 16 16" fill="currentColor">
            <path d="M6 12.5a2 2 0 1 1-1.5-1.94V4.2l7-1.6v7.4a2 2 0 1 1-1.5-1.94V5.1L6 6.1z" />
          </svg>
        </span>
        {/* 品牌字 2026-11-06：15 → 18 → 22（用户两次说「再调大一点」）。
            21 字符宽的字放在 196 的栏宽里刚好不折行。 */}
        {!rail && <b className="text-xl font-semibold tracking-[-.3px]">music-robot</b>}
      </Link>

      <nav className="flex flex-col gap-px">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            title={rail ? item.label : undefined}
            onClick={onNavigate}
            className={({ isActive }) =>
              [
                'flex items-center rounded-md border-l-2 py-2.5 text-sm transition-colors',
                rail ? 'justify-center border-transparent' : 'gap-3 px-3',
                isActive ? 'border-accent bg-[rgba(255,255,255,.055)] text-ink' : 'border-transparent text-ink-3 hover:bg-surface-hover hover:text-ink',
              ].join(' ')
            }
          >
            <Icon d={item.d} size="md" />
            {!rail && <span>{item.label}</span>}
          </NavLink>
        ))}
        {/* 歌单收进图标导轨时只留一颗入口 —— 名字太长，导轨里塞不下 */}
        {rail && (
          <NavLink
            to="/playlists"
            title="歌单"
            onClick={onNavigate}
            className={({ isActive }) =>
              [
                'flex items-center justify-center rounded-md border-l-2 py-2.5 text-sm transition-colors',
                isActive ? 'border-accent bg-[rgba(255,255,255,.055)] text-ink' : 'border-transparent text-ink-3 hover:bg-surface-hover hover:text-ink',
              ].join(' ')
            }
          >
            <Icon d="M2 4h12M2 8h12M2 12h7" size="md" />
          </NavLink>
        )}
      </nav>

      {!rail && <PlaylistNav onNavigate={onNavigate} />}
    </>
  );
}

/**
 * 侧栏的**歌单快捷入口**（2026-11-06 用户给了一张 Apple Music 的参考图：
 * 「把歌单罗列在下面，算是快捷入口，也得留一个看全部歌单的入口」）。
 *
 * 结构：「我的歌单」入口（整行可点，通往歌单页）+ 收藏 + 歌单列表（可滚动）。
 * 列表自己滚，不跟主导航抢高度 —— 歌单可能有几十个，但上面那 4 项必须一直在。
 *
 * ⚠️ 只在**展开态**渲染：图标导轨宽 64px，塞不下名字，那里只留一颗「歌单」入口
 * （见 SideNav）。窄屏抽屉里照常显示。
 */
function PlaylistNav({ onNavigate }: { onNavigate?: () => void }) {
  const location = useLocation();
  // 歌单列表接口自己是全量返回的（歌单是用户自己攒的，量级小），直接拿。
  const list = useAsync<{ items: Playlist[]; total: number }>(
    useCallback(() => api.playlists.list(), []),
    [],
  );
  const items: Playlist[] = list.data?.items ?? [];
  const total = list.data?.total ?? items.length;
  // 即使一个歌单都没有，也要保留「我的歌单 +」—— 否则新用户没地方新建。
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const toast = useToast();

  async function createPlaylist(e: FormEvent) {
    e.preventDefault();
    const value = name.trim();
    if (!value || busy) return;
    setBusy(true);
    setCreateErr(null);
    try {
      await api.playlists.create(value);
      setName('');
      setCreating(false);
      toast('已新建歌单');
      list.reload();
    } catch (e) {
      setCreateErr(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  const favActive = location.pathname === '/favorites';

  return (
    <>
    {/* 2026-11-06：和上面的主导航之间**加一条分割线**（用户要求），并整体放大一号。 */}
    <div className="mt-3 flex min-h-0 flex-1 flex-col border-t border-line-weak pt-3">
      <div className="flex items-center gap-1">
        <Link
          to="/playlists"
          onClick={onNavigate}
          title={"我的歌单（" + total + "）"}
          aria-label={"我的歌单，共 " + total + " 个"}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-3 py-2 text-sm text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
        >
          <span className="min-w-0 flex-1 truncate">我的歌单</span>
        </Link>
        <button
          type="button"
          title="新建歌单"
          aria-label="新建歌单"
          onClick={() => { setCreateErr(null); setCreating(true); }}
          className="flex size-7 shrink-0 items-center justify-center rounded-full text-ink-4 transition-colors hover:bg-surface-hover hover:text-ink"
        >
          <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden>
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {/* 收藏是内置歌单，钉在最上面 —— 它没有「全部」那种入口，只能从这里进 */}
        <Link
          to="/favorites"
          onClick={onNavigate}
          title="收藏"
          className={[
            'flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors',
            favActive ? 'bg-[rgba(255,255,255,.055)] text-ink' : 'text-ink-3 hover:bg-surface-hover hover:text-ink',
          ].join(' ')}
        >
          <svg className="ico-md shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M8 13.2S2.6 10 2.6 6.3A2.7 2.7 0 0 1 8 5a2.7 2.7 0 0 1 5.4 1.3C13.4 10 8 13.2 8 13.2z" />
          </svg>
          <span className="min-w-0 truncate">收藏</span>
        </Link>
        {items.map((pl) => {
          const active = location.pathname === `/playlists/${pl.id}`;
          return (
            <Link
              key={pl.id}
              to={`/playlists/${pl.id}`}
              onClick={onNavigate}
              title={pl.name}
              className={[
                'flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors',
                active ? 'bg-[rgba(255,255,255,.055)] text-ink' : 'text-ink-3 hover:bg-surface-hover hover:text-ink',
              ].join(' ')}
            >
              {/* 参考图里每行左边都有一枚列表图标，用同一枚 */}
              <Icon d="M2 4h12M2 8h12M2 12h7" size="md" className="text-ink-4" />
              <span className="min-w-0 truncate">{pl.name}</span>
            </Link>
          );
        })}
      </div>
    </div>
    {creating && (
      <Dialog title="新建歌单" onClose={() => { setCreating(false); setCreateErr(null); }}>
        <form onSubmit={createPlaylist} className="px-4 pb-4">
          <label className="block text-cap text-ink-3" htmlFor="new-playlist-name">歌单名字</label>
          <input
            id="new-playlist-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder="给歌单起个名字"
            className="mt-1.5 h-10 w-full rounded-md border border-line bg-black/20 px-3 text-nav text-ink outline-none transition-colors placeholder:text-ink-4 focus:border-white/20 focus:bg-black/30"
          />
          {createErr && <p className="mt-2 text-cap leading-4 text-accent">{createErr}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => { setCreating(false); setCreateErr(null); }}
              className="h-[34px] rounded-full border border-line px-4 text-note text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim()}
              className="h-[34px] rounded-full bg-accent-strong px-4 text-note font-medium text-canvas transition-colors hover:brightness-95 disabled:opacity-40"
            >
              {busy ? '新建中…' : '新建'}
            </button>
          </div>
        </form>
      </Dialog>
    )}
    </>
  );
}

/**
 * 侧栏底部的**账号入口**（头像 + 名字 + 角色）。
 *
 * 2026-11-05：从顶栏右上角搬到这里。用户的原话是「全部收到侧边栏的底部」——
 * 右上角只剩一颗头像孤零零挂着，既不成组、也没有可读的身份信息；
 * 收进侧栏底部之后，「我是谁 / 设置 / 退出」三件事挨在一起，跟桌面应用的通行做法一致。
 *
 * `rail`（折叠成图标导轨）时只显示首字圆点，菜单照旧向上弹。
 */
function UserMenu({ rail = false }: { rail?: boolean }) {
  const { user, logout } = useSession();
  const initial = (user?.username ?? '?').trim().charAt(0).toUpperCase();

  return (
    <MenuButton
      title="账号"
      align="left"
      wrapperClass="w-full"
      triggerClass={
        rail
          ? 'flex w-full justify-center rounded-md py-2 text-ink-4 transition-colors hover:bg-surface-hover hover:text-ink'
          : // 2026-11-06：不再是一张独立的卡片 —— 底部只留**一排**：左边头像+名字、右边设置。
            // 悬停**不给底色块**（用户：hover 的卡片样式也都去掉），只让文字亮一档。
            'group flex w-full min-w-0 items-center gap-2.5 px-2 py-1.5 text-left'
      }
      header={
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent-strong text-lead font-medium text-canvas">
            {initial}
          </span>
          <span className="min-w-0">
            <span className="block overflow-hidden text-nav text-ellipsis whitespace-nowrap text-ink">
              {user?.username ?? '未登录'}
            </span>
            <span className="block text-cap text-ink-4">
              {user?.role === 'admin' ? '管理员' : '普通用户'}
            </span>
          </span>
        </div>
      }
      items={[
        {
          label: '退出登录',
          danger: true,
          onClick: () => {
            // 同时清服务端的媒体 cookie —— 它是 HttpOnly，JS 删不掉
            void api.auth
              .logout()
              .catch(() => {
                /* 登出接口失败不该挡住本地登出 */
              })
              .then(logout);
          },
        },
      ]}
    >
      {rail ? (
        <span className="flex size-8 items-center justify-center rounded-full bg-surface text-nav font-medium text-ink-2">
          {initial}
        </span>
      ) : (
        <>
          {/* 2026-11-06：头像 28 → 32、首字 11 → 13、名字 15 → 16（用户「放大一点」）。
              它和右边那颗 18px 的齿轮是一行，太小了整行像条说明文字。 */}
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface text-note font-medium text-ink-2">
            {initial}
          </span>
          <span className="min-w-0 flex-1 truncate text-lead text-ink-2 transition-colors group-hover:text-ink">
            {user?.username ?? '未登录'}
          </span>
        </>
      )}
    </MenuButton>
  );
}

/**
 * 顶栏搜索。回车跳 `/search?q=`（整库搜索，不是本地过滤）。
 *
 * 2026-11-04 加了**即时建议**：输入 2 个字以上，250ms 防抖后拉一次 `/api/search`，
 * 下拉最多 6 首，点一条直接播。以前只有一个「回车才动」的框 —— 用户得先知道
 * 库里有没有这首歌，而灵感往往就断在那一次跳页上。
 *
 * 键盘：↑↓ 选项、回车播放选中项（没选中就是跳结果页）、Esc 收起。
 * 全局 `⌘K / Ctrl+K` 会聚焦这个框（见 useGlobalKeys）。
 */
function SearchBox() {
  const navigate = useNavigate();
  const player = usePlayer();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Song[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 防抖：每敲一个字都发请求既浪费也抖
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      api
        .search(term, { page_size: 6 })
        .then((r) => {
          setHits(r.items);
          setActive(-1);
        })
        .catch(() => setHits([]));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [q]);

  // 点外面收起
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!inputRef.current?.closest('form')?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  function go() {
    const v = q.trim();
    if (!v) return;
    setOpen(false);
    navigate(`/search?q=${encodeURIComponent(v)}`);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      setOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (e.key === 'ArrowDown' && hits.length > 0) {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (i + 1) % hits.length);
      return;
    }
    if (e.key === 'ArrowUp' && hits.length > 0) {
      e.preventDefault();
      setActive((i) => (i <= 0 ? hits.length - 1 : i - 1));
      return;
    }
    if (e.key === 'Enter') {
      const picked = hits[active];
      if (picked) {
        e.preventDefault();
        player.playList(hits, active);
        setOpen(false);
        return;
      }
      e.preventDefault();
      go();
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
      className="relative w-full max-w-[460px]"
    >
      <div className="flex h-9 w-full items-center gap-2 rounded-full bg-surface px-4 text-nav text-ink-4 transition-colors focus-within:bg-surface-hover">
        <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
          <circle cx="7" cy="7" r="4.6" />
          <path d="m10.6 10.6 3 3" />
        </svg>
        <input
          id="global-search"
          ref={inputRef}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="搜索歌曲 / 歌手 / 专辑"
          autoComplete="off"
          className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-0 placeholder:text-ink-4"
        />
      </div>

      {open && q.trim().length >= 2 && (
        <div className="absolute top-[42px] left-0 z-50 w-full overflow-hidden rounded-xl border border-line bg-float py-1 shadow-[0_16px_48px_#000a]">
          {hits.length === 0 ? (
            <p className="px-4 py-3 text-cap text-ink-4">没有匹配的歌曲</p>
          ) : (
            <ul>
              {hits.map((s, i) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(i)}
                    onClick={() => {
                      player.playList(hits, i);
                      setOpen(false);
                    }}
                    className={[
                      'flex w-full items-center gap-3 px-3 py-2 text-left transition-colors',
                      i === active ? 'bg-surface-hover' : '',
                    ].join(' ')}
                  >
                    <Cover id={s.id} className="size-8 shrink-0" rounded="rounded" glyphClass="text-xs" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-nav text-ink">{s.title ?? '（无标题）'}</span>
                      <span className="block truncate text-micro text-ink-4">{s.artists ?? '（未知歌手）'}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={go}
            className="mt-0.5 w-full border-t border-line-weak px-4 py-2.5 text-left text-cap text-ink-3 transition-colors hover:text-ink"
          >
            搜索「{q.trim()}」的全部结果 →
          </button>
        </div>
      )}
    </form>
  );
}

/** 常驻顶栏。窄屏左边多一颗汉堡（侧边栏收进抽屉）。 */
function TopBar({ onMenu }: { onMenu: () => void }) {
  return (
    <header className="flex h-[64px] shrink-0 items-center gap-3 px-5 max-[1024px]:px-4 max-[900px]:h-[60px] max-[900px]:gap-2 max-[900px]:px-3">
      <button
        type="button"
        title="菜单"
        aria-label="打开菜单"
        onClick={onMenu}
        className="flex size-9 shrink-0 items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink min-[901px]:hidden"
      >
        <Icon d="M2 4h12M2 8h12M2 12h12" size="md" />
      </button>

      <SearchBox />
      <span className="flex-1" />

      {/* 2026-11-05：右上角**什么都不放**了。
          设置与账号都收进侧栏底部（用户要求「全部收到侧边栏的底部」）——
          顶栏只留搜索这一件事，横条才能安静。 */}

    </header>
  );
}

/**
 * 全局快捷键。
 *
 * | 键 | 作用 |
 * |---|---|
 * | 空格 | 播放 / 暂停 |
 * | ← / → | 上一首 / 下一首 |
 * | Shift + ← / → | 后退 / 前进 5 秒 |
 * | ⌘K / Ctrl+K | 聚焦顶栏搜索 |
 *
 * 三条约束：
 * 1. **焦点在输入框里就什么都不做** —— 否则打字空格会变成暂停（实测过）。
 * 2. 焦点在按钮 / 链接上时也不抢空格：那是「按下它」的意思。
 * 3. 全屏浮层（设置 / 播放页 / 编辑页）里不生效：它们有自己的 Esc 语义，
 *    方向键还可能是在列表里移动。判断方式是看有没有 `[data-overlay]` 打开着。
 */
function useGlobalKeys() {
  const player = usePlayer();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        document.getElementById('global-search')?.focus();
        return;
      }
      if (document.querySelector('[data-overlay]')) return;

      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName ?? '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;

      if (e.key === ' ') {
        if (tag === 'BUTTON' || tag === 'A') return;
        e.preventDefault();
        player.toggle();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) player.seek(player.positionMs + 5000);
        else player.next();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) player.seek(Math.max(0, player.positionMs - 5000));
        else player.prev();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [player]);
}


/**
 * 侧栏底部的**工具区**：活动状态 / 设置 / 账号 / 收起。
 *
 * 2026-11-05：这几样原来分散在三处（活动在侧栏、设置与头像在顶栏右上角、
 * 收起在导航末尾）。用户要求「全部收到侧边栏的底部」—— 现在它们是一条竖向的、
 * 与导航之间有细线隔开的工具区；窄屏抽屉里复用同一份（去掉收起，改成点击即关抽屉）。
 */
function SideFooter({ rail, onNavigate }: {
  rail: boolean;
  /** 抽屉里用：点任何一项都顺手把抽屉关掉。 */
  onNavigate?: () => void;
}) {
  /**
   * 设置图标（齿轮）。
   *
   * 2026-11-06 换过一次：原来那只是 16×16 里手绘的十二齿小齿轮，放大到 21px 之后
   * 齿距和中心圆都不匀，用户说「感觉不对劲」。换成 24 格的标准齿轮（外圈是圆头齿、
   * 中心圆 3），描边 1.6 在 21px 下等效约 1.4px，和站内其它 16 格图标同粗细。
   */
  const gear = (
    <svg
      className="ico-sm shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      // 24 格的图标缩到 16px，线宽按比例补（1.8 会细到 1.2px，2 才是 ~1.33px）
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );

  /**
   * 折叠态只用图标（竖着排）：活动状态 / 设置 / 账号。
   */
  if (rail) {
    return (
      <div className="mt-2 flex flex-col items-center gap-1 border-t border-line-weak pt-2">
        <ScrapeIndicator rail />
        <Link
          to="/settings"
          onClick={onNavigate}
          title="设置"
          className="flex size-9 items-center justify-center rounded-md text-ink-4 transition-colors hover:bg-surface-hover hover:text-ink"
        >
          {gear}
        </Link>
        <UserMenu rail />
      </div>
    );
  }

  return (
    <div className="mt-2 border-t border-line-weak pt-2">
      <ScrapeIndicator rail={false} />

      {/*
       * 展开态是**一排**：左边「头像 + 名字」（点开账号菜单），右边「⚙ 设置」。
       *
       * 2026-11-06 用户：「去掉那个收缩的按钮，只保留头像 / 名字 / 设置，放在一排，
       * 左右结构，去掉卡片的样式」。原来这里是两行 —— 上面一行「设置 + 收起」，
       * 下面一张独立底色的账号卡；三样东西等重地叠着，还在侧栏最底部多出一个卡片。
       * 现在没有卡片、没有收起钮（侧栏在 <1180 会自动收成图标栏），一行左右对齐。
       */}
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">
          <UserMenu />
        </div>
        {/* 只留齿轮（用户 2026-11-06：「设置文字也不需要，就留个图标就行」），
            悬停同样不给底色，只提亮。 */}
        <Link
          to="/settings"
          onClick={onNavigate}
          title="设置"
          aria-label="设置"
          className="flex shrink-0 items-center justify-center px-2 py-1.5 text-ink-3 transition-colors hover:text-ink"
        >
          {gear}
        </Link>
      </div>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  // 窄屏抽屉。桌面侧边栏是常驻的，这个状态只在 <900px 有意义。
  useGlobalKeys();
  const [drawer, setDrawer] = useState(false);
  /**
   * 侧栏收不收起**只由视口决定**（用户 2026-11-06 让去掉底部那颗手动收起钮）：
   * < 1180 自动变成图标导轨，宽了就展开。手动那套状态连同 localStorage 偏好一起删了 ——
   * 按钮都没了，留一个改不动的状态只会误导下一个接手的人。
   */
  const rail = useNeedRail();

  // 抽屉开着时按 Esc 关掉
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawer(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawer]);

  return (
    <div className="flex h-full">
      {/* 桌面侧边栏：<900px 整个不渲染（不是缩窄）。宽度在展开 / 图标导轨之间切 */}
      <aside
        className={[
          'hidden shrink-0 flex-col border-r border-line-weak bg-[linear-gradient(180deg,rgba(255,255,255,.012),transparent_32%)] p-[14px_10px_10px] transition-[width] duration-200 min-[901px]:flex',
          // 展开态**跟着屏宽走**（用户 2026-11-06：「宽度不要固定，随屏幕整体宽度变长」）：
          // 15vw 在 1440 上就是 216（和原来一样），宽屏到 300 封顶，窄屏低到 200 兜底。
          // 用 clamp 而不是百分比，是因为百分比的基数还包含内边距，窄屏会挤成一条缝。
          rail ? 'w-[64px]' : 'w-[clamp(200px,15vw,300px)]',
        ].join(' ')}
      >
        <SideNav rail={rail} />
        <span className="flex-1" />

        {/* 底部工具区：**与导航之间用一条细线隔开** —— 细线以上是导航，以下是工具
            （刮削活动状态 + 设置 + 账号）。 */}
        <SideFooter rail={rail} />
      </aside>

      {/* 窄屏抽屉：盖在内容上，点遮罩 / 点导航 / 按 Esc 都关 */}
      {drawer && (
        <div className="fixed inset-0 z-50 min-[901px]:hidden">
          <div className="absolute inset-0 bg-scrim" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-[240px] flex-col border-r border-line bg-canvas p-[14px_10px_10px] shadow-[0_0_40px_#000a]">
            <SideNav rail={false} onNavigate={() => setDrawer(false)} />
            <span className="flex-1" />
            <SideFooter rail={false} onNavigate={() => setDrawer(false)} />
          </aside>
        </div>
      )}

      <main className="relative flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setDrawer(true)} />
        {children}
      </main>
    </div>
  );
}

export { Icon };