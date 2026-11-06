import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import type { Song } from '@music-robot/core';
import { MenuButton } from '@/components/menu.tsx';
import { ScrapeIndicator } from '@/components/scrape-indicator.tsx';
import Cover from '@/components/cover.tsx';
import { api } from '@/lib/client.ts';
import { usePlayer } from '@/lib/player.tsx';
import { useSession } from '@/lib/session.tsx';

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
  { to: '/playlists', label: '歌单', d: 'M2 4h12M2 8h12M2 12h7' },
];

/** 侧边栏收起与否的持久化键。**UI 偏好，不进 core**（core 不碰 localStorage）。 */
const RAIL_KEY = 'music-robot.sidebar.rail';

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

function readRail(): boolean {
  try {
    return localStorage.getItem(RAIL_KEY) === 'rail';
  } catch {
    // 隐私模式 / 禁用存储 —— 读不到就按展开态，不影响使用
    return false;
  }
}

/** 导航图标。尺寸走 `.ico-*`（值来自 `--icon-*`），不写死像素。 */
function Icon({ d, size = 'sm' }: { d: string; size?: 'xs' | 'sm' | 'md' | 'lg' }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`ico-${size} shrink-0`}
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
        <span className="flex size-[26px] shrink-0 items-center justify-center rounded-md bg-accent text-white">
          <svg className="ico-sm" viewBox="0 0 16 16" fill="currentColor">
            <path d="M6 12.5a2 2 0 1 1-1.5-1.94V4.2l7-1.6v7.4a2 2 0 1 1-1.5-1.94V5.1L6 6.1z" />
          </svg>
        </span>
        {/* 品牌字 2026-11-06 从 15 提到 18：侧栏里它是最上面一行，15 号看着像导航项 */}
        {!rail && <b className="text-section font-semibold tracking-[-.2px]">music-robot</b>}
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
                'flex items-center rounded-md py-2.5 text-sm transition-colors',
                rail ? 'justify-center' : 'gap-3 px-3',
                isActive ? 'bg-surface text-ink' : 'text-ink-3 hover:bg-surface-hover hover:text-ink',
              ].join(' ')
            }
          >
            <Icon d={item.d} size="md" />
            {!rail && <span>{item.label}</span>}
          </NavLink>
        ))}
      </nav>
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
          : 'flex w-full items-center gap-2.5 rounded-lg bg-surface px-2.5 py-2 text-left transition-colors hover:bg-surface-hover'
      }
      header={
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-lead font-medium text-white">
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
        <span className="flex size-7 items-center justify-center rounded-full bg-surface text-note font-medium text-ink-2">
          {initial}
        </span>
      ) : (
        <>
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface text-micro font-medium text-ink-2">
            {initial}
          </span>
          <span className="min-w-0 flex-1 truncate text-nav text-ink-2">
            {user?.username ?? '未登录'}
          </span>
          <svg
            className="ico-xs shrink-0 text-ink-4"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M4.5 10 8 6.5 11.5 10" />
          </svg>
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
function SideFooter({
  rail,
  showToggle,
  onToggle,
  onNavigate,
}: {
  rail: boolean;
  showToggle: boolean;
  onToggle: () => void;
  /** 抽屉里用：点任何一项都顺手把抽屉关掉。 */
  onNavigate?: () => void;
}) {
  const gear = (
    <svg
      className="ico-sm shrink-0"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6.9 1.9h2.2l.3 1.5c.4.15.8.35 1.15.6l1.4-.7 1.1 1.9-1.2 1c.05.25.08.5.08.75s-.03.5-.08.75l1.2 1-1.1 1.9-1.4-.7c-.35.25-.75.45-1.15.6l-.3 1.5H6.9l-.3-1.5a4.6 4.6 0 0 1-1.15-.6l-1.4.7-1.1-1.9 1.2-1a4.7 4.7 0 0 1 0-1.5l-1.2-1 1.1-1.9 1.4.7c.35-.25.75-.45 1.15-.6z" />
      <circle cx="8" cy="8" r="1.8" />
    </svg>
  );

  /**
   * 折叠态只用图标，竖着排 —— 图标之间再怎么挤也不会像「三行文字叠在一起」。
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
        {showToggle && (
          <button
            type="button"
            onClick={onToggle}
            title="展开侧边栏"
            aria-label="展开侧边栏"
            className="flex size-9 items-center justify-center rounded-md text-ink-4 transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <Icon d="M6 3.5 11 8l-5 4.5" size="sm" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="mt-2 border-t border-line-weak pt-3">
      <ScrapeIndicator rail={false} />

      {/*
       * 展开态只有**两行**：
       *   ① 设置 + 收起（收起缩成右侧一颗 32px 图标钮 —— 它是窗口控件，不配占一整行）
       *   ② 账号块（独立底色的一块，跟上面的行拉开）
       * 之前是三行等重的文字竖着叠，用户说「挤成这样好看嘛」—— 问题不是间距小，
       * 是三样不同性质的东西被排成了一模一样的三行。
       */}
      <div className="flex items-center gap-1">
        <Link
          to="/settings"
          onClick={onNavigate}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-3 py-2 text-nav text-ink-4 transition-colors hover:bg-surface-hover hover:text-ink"
        >
          {gear}
          <span>设置</span>
        </Link>
        {showToggle && (
          <button
            type="button"
            onClick={onToggle}
            title="收起侧边栏"
            aria-label="收起侧边栏"
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-ink-4 transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <Icon d="M10 3.5 5 8l5 4.5" size="sm" />
          </button>
        )}
      </div>

      <div className="mt-2.5">
        <UserMenu />
      </div>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  // 窄屏抽屉。桌面侧边栏是常驻的，这个状态只在 <900px 有意义。
  useGlobalKeys();
  const [drawer, setDrawer] = useState(false);
  // 用户自己选的收起状态（持久化，见 RAIL_KEY）
  const [userRail, setUserRail] = useState(readRail);
  // 视口太窄就自动收起 —— 这是**强制**的，所以那种情况下不显示切换按钮
  const autoRail = useNeedRail();
  const rail = autoRail || userRail;

  useEffect(() => {
    try {
      localStorage.setItem(RAIL_KEY, userRail ? 'rail' : 'full');
    } catch {
      /* 存不了就存不了，下次回来按展开态 */
    }
  }, [userRail]);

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
          'hidden shrink-0 flex-col border-r border-line-weak bg-black/15 p-[14px_10px_10px] transition-[width] duration-200 min-[901px]:flex',
          rail ? 'w-[64px]' : 'w-[216px]',
        ].join(' ')}
      >
        <SideNav rail={rail} />
        <span className="flex-1" />

        {/* 底部工具区：**与导航之间用一条细线隔开**。
            以前「收起」紧跟在一串导航项后面，看起来像第 7 个导航项 —— 但它不是导航，
            是窗口控件（用户 2026-11-05 反馈「这个地方很难受」）。
            现在：细线以上是导航，以下是工具（活动状态 + 收起），且收起贴在最底部。 */}
        <SideFooter
          rail={rail}
          showToggle={!autoRail}
          onToggle={() => setUserRail((v) => !v)}
        />
      </aside>

      {/* 窄屏抽屉：盖在内容上，点遮罩 / 点导航 / 按 Esc 都关 */}
      {drawer && (
        <div className="fixed inset-0 z-50 min-[901px]:hidden">
          <div className="absolute inset-0 bg-scrim" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-[240px] flex-col border-r border-line bg-canvas p-[14px_10px_10px] shadow-[0_0_40px_#000a]">
            <SideNav rail={false} onNavigate={() => setDrawer(false)} />
            <span className="flex-1" />
            <SideFooter rail={false} showToggle={false} onToggle={() => {}} onNavigate={() => setDrawer(false)} />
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
