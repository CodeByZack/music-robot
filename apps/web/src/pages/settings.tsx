import { useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router';
import { LibrarySection } from '@/pages/settings/library-section.tsx';
import { PluginsSection } from '@/pages/settings/plugins-section.tsx';
import { ReportsSection } from '@/pages/settings/reports-section.tsx';
import { RequestsSection } from '@/pages/settings/requests-section.tsx';
import { ScrapeSection } from '@/pages/settings/scrape-section.tsx';
import { StatsSection } from '@/pages/stats.tsx';
import { UsersSection } from '@/pages/settings/users-section.tsx';
import { useOverlayClose, useEscapeToClose } from '@/lib/use-overlay-close.ts';
import { api } from '@/lib/client.ts';
import { useSession } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 设置（全屏浮层）。
 *
 * ## 从「一条长滚动」到「一页一块」
 *
 * 以前左栏 5 项，但「音乐库」那一项里塞了**四个大面板**（库根 / 自动扫描 / 插件目录 /
 * 插件开关 / 刮削 / 批次记录），一屏滚不到底，而且没有任何页内标题告诉你现在在哪。
 * 现在每项一页，内容区有标题 + 一行说明，分节是 URL（`/settings/scrape` 可分享、可刷新）。
 *
 * ## 2026-11-05 晚：重排
 *
 * 用户反馈「乱糟糟的」。三处根因，都不是配色问题：
 *
 * 1. **一列铺满 1131px**。说明文字一行能到 60 多个汉字，行右端的按钮离标题一百多像素，
 *    眼睛要在同一行里横跳。现在整块（左栏 + 内容）固定 1040 居中，行宽落到 710 上下。
 * 2. **标题重复**。「点歌请求」页里再写一遍「点歌请求」、「播放统计」上下各一次 ——
 *    单节页面的面板标题已经去掉（见 `components/panel.tsx`）。
 * 3. **说明写成文档**。库根那一块原来有三段解释（数据库 / 环境变量 / 立即生效），
 *    读完才知道开关在哪。现在压到一行，只留「改了会不会生效、还要再做什么」。
 *
 * 左栏不再分「管理 / 我的」两组：分组标签只剩两条、每条下面两三项，标签本身就成了
 * 噪音；六项直接排下来，靠间距和选中底色分段就够。
 */
interface SettingsSection {
  id: 'library' | 'scrape' | 'requests' | 'reports' | 'users' | 'stats';
  /** 左栏标签。 */
  label: string;
  /** 内容区标题（比左栏标签长一点时写，多数与 `label` 相同）。 */
  title?: string;
  /** 内容区一行说明：这一节能做什么。**一句话，不写实现细节。** */
  desc: string;
  /** 左栏与内容区标题旁边的图标（16×16 描边路径，和主侧栏同一套画法）。 */
  icon: string;
  /** 仅管理员可见（普通用户点进去只会看到 403 文案，干脆不给这一项）。 */
  adminOnly?: boolean;
  /** 左栏角标：从 `GET /api/library/stats` 取哪个数字。 */
  badge?: 'pending';
}

const SECTIONS: SettingsSection[] = [
  {
    id: 'library',
    icon: 'M8 2.4 14.2 5.8 8 9.2 1.8 5.8z M2.6 9.6 8 12.5l5.4-2.9',
    label: '音乐库管理',
    desc: '曲库在哪、什么时候扫。',
    adminOnly: true,
  },
  {
    id: 'scrape',
    icon: 'M3 13 9.5 6.5 M9.5 6.5 12 4l2 2-2.5 2.5 M5 3l.7 1.6L7.3 5.3 5.7 6 5 7.6 4.3 6 2.7 5.3 4.3 4.6z',
    label: '刮削管理',
    desc: '插件怎么抓，结果落到哪。',
    adminOnly: true,
    badge: 'pending',
  },
  {
    id: 'requests',
    // 一张带折角的纸 + 两行字（原来那个光板矩形在 16px 下看不出来是纸）
    icon: 'M4 2.5h5.2L12 5.3v8.2H4z M9.2 2.5v2.8H12 M6 8h4 M6 10.4h4',
    // 2026-11-06：从「点歌请求」改成「歌曲请求」。
    // 原来那个「点歌」在音乐 App 里更常指「现在放这首」（我们自己也有「下一首播放」），
    // 而这一节是「库里没有、用户想要」的登记簿。用户比较后选了「歌曲请求」——
    // 比「缺歌请求」温和，也比「点歌」不歧义。
    label: '歌曲请求',
    desc: '搜不到的歌，用户可以在这里提。',
  },
  {
    id: 'reports',
    // 旗子：旗杆 + 旗面（原来的旗面在 16px 下糊成一根竖线）
    icon: 'M4 2.6v10.9 M4 3.4h7.3l-1.8 2.4 1.8 2.4H4',
    label: '问题标记',
    desc: '用户报上来的信息问题。改好回这里点完成。',
    adminOnly: true,
  },
  {
    id: 'users',
    icon: 'M6 8.2a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6z M1.8 13.2a4.2 4.2 0 0 1 8.4 0 M11.4 4.2a2 2 0 0 1 0 3.9 M12 13.2c0-1.6-.5-2.9-1.4-3.8',
    label: '用户管理',
    desc: '账号与角色。',
    adminOnly: true,
  },
  {
    id: 'stats',
    icon: 'M2.5 13.5V9 M6.2 13.5V4.5 M9.8 13.5V7 M13.5 13.5V2.8',
    label: '统计',
    title: '播放统计',
    desc: '只算你自己的播放记录。',
  },
];

type SectionId = SettingsSection['id'];

export default function SettingsPage() {
  // 分节来自 URL（`/settings/stats` 可直接分享 / 刷新），没写就默认「音乐库」。
  const { section: rawSection } = useParams<{ section: string }>();
  const navigate = useNavigate();
  const section = (rawSection as SectionId | undefined) ?? 'library';
  const setSection = (id: SectionId) => navigate(`/settings/${id}`, { replace: true });

  // 2026-11-06：去掉进场 / 退场动画（用户：「打开设置页面那个过渡动画先删了，不自然」）。
  // 连那 180ms 的退场等待一起去掉 —— 没有动画还等，就只是「点了半天没反应」。
  const { close } = useOverlayClose('/', 0);
  useEscapeToClose(close);
  const { user } = useSession();

  // 角标数字：一次拿全（曲库概况 + 待处理请求/标记）。失败就当没有角标。
  const { data: stats } = useAsync(() => api.library.stats(), []);
  const isAdmin = user?.role === 'admin';
  const visibleSections = SECTIONS.filter((s) => !s.adminOnly || isAdmin);

  /**
   * 真正渲染的分节。
   *
   * ⚠️ **不能直接用 `section`**：初始值是 `library`，而它是 adminOnly ——
   * 普通用户看不到那一项，于是所有 `section === 'x'` 都不成立、**内容区一片空白**。
   * 当前分节不可见时退回第一个可见分节。
   */
  const active = visibleSections.some((s) => s.id === section)
    ? section
    : (visibleSections[0]?.id ?? section);
  const activeSection = visibleSections.find((s) => s.id === active);
  const navRef = useRef<HTMLElement | null>(null);

  // 窄屏导航是横向滚动条：切节后把当前项滚进可视区，避免 active 停在屏幕外。
  useEffect(() => {
    const el = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    el?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [active]);


  function badgeOf(s: SettingsSection): number | null {
    if (!stats || s.badge !== 'pending') return null;
    return stats.counts.scrape.pending;
  }

  return (
    <div
      data-overlay
      // 底色用**平涂**的 canvas 而不是 app-bg 竖向渐变：渐变底上叠半透明/中灰的卡片，
      // 同一张卡的上半截和下半截对比度不一样，看着「脏」。设置页整页平涂，卡片就一致了。
      className="bg-canvas fixed inset-0 z-50 flex flex-col overflow-hidden"
    >
      {/* 标题栏通栏（返回 + 标题靠左、关闭靠右）：它是「窗口」的一部分，
          不跟着下面那块 1040 的工作区一起居中。
          2026-11-16：从「首页 / 设置 / 分节」的面包屑换成「‹ 返回 + 标题 + 分节」——
          面包屑三段同字号时像一串标题，看不出哪一段能点；返回箭头和标签页编辑、
          候选确认那几个浮层页长成了同一套。 */}
      <header className="shrink-0 border-b border-line-weak">
        <div className="flex h-[64px] w-full items-center gap-2 px-5">
          <button
            type="button"
            onClick={close}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md pr-2 text-lead text-ink-3 transition-colors hover:text-ink"
          >
            <svg
              className="ico-xs"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M10 3.5 5 8l5 4.5" />
            </svg>
            返回
          </button>
          {/* 2026-11-20：分节标题块已去掉，通栏补回「设置 / 当前分节」。
              这不是重复大标题，只是一条稳定的定位；窄屏左栏会横向滚，通栏至少能告诉用户现在在哪。 */}
          <span className="mx-1 h-3.5 w-px shrink-0 bg-line" />
          <span className="shrink-0 text-nav text-ink-3">设置</span>
          <span className="shrink-0 text-nav text-ink-4">/</span>
          <span className="min-w-0 truncate text-nav text-ink-2">{activeSection?.label}</span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={close}
            title="关闭"
            aria-label="关闭设置"
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      </header>

      {/* 左栏贴左边、内容铺满剩余宽度（用户 2026-11-06：「整体靠左，不要居中对齐」）。
          之前为了控行宽把整块 1040 居中；现在是一张张卡，卡自己会收住行宽，再居中
          只会两边都空。 */}
      <div className="flex min-h-0 flex-1">
        {/* 窄屏：导航变成内容**上方**的一条横向 tab。以前是同一个 flex 行里的兄弟，
            而 tab 又 `shrink-0` —— 520px 下导航占走 600px，正文被挤成一字一行。 */}
        <div className="flex min-h-0 w-full flex-col px-6 max-[640px]:px-0 min-[701px]:flex-row">
          {/* 分节导航：窄屏横向 tab，桌面左栏。
              pt-4 与右边内容列的 pt-4 对齐 —— 否则第一个分节比第一张卡高 4px，
              两列的顶端看着不齐（2026-11-16 用户指出）。 */}
          <nav ref={navRef} className="flex shrink-0 items-center gap-1 overflow-x-auto px-0 py-2 max-[700px]:w-full max-[700px]:px-4 min-[701px]:w-[196px] min-[701px]:flex-col min-[701px]:items-stretch min-[701px]:gap-0.5 min-[701px]:overflow-visible min-[701px]:pt-4 min-[701px]:pr-5">
            {visibleSections.map((s) => {
              const badge = badgeOf(s);
              const on = active === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSection(s.id)}
                  aria-current={on ? 'page' : undefined}
                  className={[
                    'flex shrink-0 items-center gap-2.5 rounded-md border-l-2 px-3 py-2.5 text-left text-sm whitespace-nowrap transition-colors min-[701px]:w-full',
                    // 和主侧栏同一套选中态：2px 暖白左线 + 5.5% 白底，不再用强调色块。
                    on
                      ? 'border-accent bg-[rgba(255,255,255,.055)] text-ink'
                      : 'border-transparent text-ink-3 hover:bg-surface-hover hover:text-ink',
                  ].join(' ')}
                >
                  <svg
                    className="ico-md shrink-0"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden
                  >
                    <path d={s.icon} />
                  </svg>
                  <span className="min-w-0 flex-1 truncate">{s.label}</span>
                  {badge != null && badge > 0 && (
                    <span className="shrink-0 rounded-md bg-accent-soft px-1.5 text-micro text-accent tabular-nums">
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="settings-scroll min-h-0 flex-1 overflow-auto pt-4 pb-6 pr-0 pl-8 max-[1024px]:pl-6 max-[700px]:pl-4 max-[640px]:pr-4 min-[701px]:border-l min-[701px]:border-line-weak">
            <div className="w-full pb-12">
              {/* 2026-11-16：分节标题块（图标 + 大标题 + 一句说明）整块去掉 ——
                  标题栏已经写着「设置」，左栏也高亮着当前分节，这里再写一遍只是把
                  第一张卡片往下推 100px。分节名与说明仍留在 SECTIONS 里（左栏的
                  title 属性 / 无障碍标签还在用）。 */}

              {active === 'library' && <LibrarySection />}
              {active === 'scrape' && (
                <>
                  {/* 顺序 = 实际流程：先定「抓什么」（插件），再定「结果落哪」（写入 / 批量） */}
                  <PluginsSection />
                  <ScrapeSection />
                </>
              )}
              {active === 'requests' && <RequestsSection />}
              {active === 'reports' && <ReportsSection />}
              {active === 'users' && <UsersSection />}
              {active === 'stats' && <StatsSection embedded />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}