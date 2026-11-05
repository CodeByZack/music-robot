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
 * ## 2026-11-04 重新规划：从「一条长滚动」变成「一页一块」
 *
 * 以前左栏 5 项，但「音乐库」那一项里塞了**四个大面板**（库根 / 自动扫描 / 插件目录 /
 * 插件开关 / 刮削 / 批次记录），一屏滚不到底，而且没有任何页内标题告诉你现在在哪。
 *
 * 现在：
 *
 * 1. **左栏分两组**：自上而下是「管理」（音乐库 / 刮削 / 点歌请求 / 问题标记 / 用户管理）
 *    与「我的」（统计）。分组标签比再加一层缩进更省地方。
 * 2. **音乐库与刮削拆成两项**。2026-10-27 曾经合并过，理由是「扫完想看待刮削数
 *    不用点两次导航」—— 这个诉求现在由**左栏上的角标**（待刮 12）解决，比合并更好：
 *    数字直接露在导航上，一次都不用点。
 * 3. 内容区有**页内标题 + 一行说明**，不再直接怼三个面板。
 * 4. 内容最大宽 820 居中：设置项的说明文字太长会难读。
 *
 * ## 分节是 URL
 *
 * `/settings/scrape` 可以直接分享 / 刷新，不再只是本地状态。
 */
interface SettingsSection {
  id: 'library' | 'scrape' | 'requests' | 'reports' | 'users' | 'stats';
  label: string;
  /** 左栏的两个分组 */
  group: '管理' | '我的';
  /** 内容区标题（比左栏标签更长、更完整） */
  title: string;
  /** 内容区一行说明：这一节能做什么。 */
  desc: string;
  /** 左栏图标（16×16 描边路径，和主侧栏同一套画法）。 */
  icon: string;
  /** 仅管理员可见（普通用户点进去只会看到 403 文案，干脆不给这一项）。 */
  adminOnly?: boolean;
  /** 左栏角标：从 lib/stats 取哪个数字。 */
  badge?: 'pending' | 'openRequests' | 'openReports';
}

const SECTIONS: SettingsSection[] = [
  {
    id: 'library',
    icon: 'M8 2.4 14.2 5.8 8 9.2 1.8 5.8z M2.6 9.6 8 12.5l5.4-2.9',
    label: '音乐库',
    group: '管理',
    title: '音乐库',
    desc: '曲库根、扫描与自动刷新。所有接口仅管理员可用。',
    adminOnly: true,
  },
  {
    id: 'scrape',
    icon: 'M3 13 9.5 6.5 M9.5 6.5 12 4l2 2-2.5 2.5 M5 3l.7 1.6L7.3 5.3 5.7 6 5 7.6 4.3 6 2.7 5.3 4.3 4.6z',
    label: '刮削',
    group: '管理',
    title: '刮削',
    desc: '插件决定抓什么，这里决定结果落到哪、什么时候跑。',
    adminOnly: true,
    badge: 'pending',
  },
  {
    id: 'requests',
    icon: 'M3 12.5V4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v6A1.5 1.5 0 0 1 11.5 12H6z',
    label: '点歌请求',
    group: '管理',
    title: '点歌请求',
    desc: '用户搜不到时提交的请求；可以改状态、关联到已有曲目。',
  },
  {
    id: 'reports',
    icon: 'M4 2.5v11 M4 3.2h7.5l-1.6 2.4 1.6 2.4H4',
    label: '问题标记',
    group: '管理',
    title: '问题标记',
    desc: '「这首歌有问题」的标记，处理完点完成即消失。',
    adminOnly: true,
    badge: 'openReports',
  },
  {
    id: 'users',
    icon: 'M6 8.2a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6z M1.8 13.2a4.2 4.2 0 0 1 8.4 0 M11.4 4.2a2 2 0 0 1 0 3.9 M12 13.2c0-1.6-.5-2.9-1.4-3.8',
    label: '用户管理',
    group: '管理',
    title: '用户管理',
    desc: '建号、改角色、改密码。新用户默认是普通用户。',
    adminOnly: true,
  },
  {
    id: 'stats',
    icon: 'M2.5 13.5V9 M6.2 13.5V4.5 M9.8 13.5V7 M13.5 13.5V2.8',
    label: '统计',
    group: '我的',
    title: '播放统计',
    desc: '只统计你自己的播放记录（其他人的数据看不到）。',
  },
];

type SectionId = SettingsSection['id'];

export default function SettingsPage() {
  // 分节来自 URL（`/settings/stats` 可直接分享 / 刷新），没写就默认「音乐库」。
  const { section: rawSection } = useParams<{ section: string }>();
  const navigate = useNavigate();
  const section = (rawSection as SectionId | undefined) ?? 'library';
  const setSection = (id: SectionId) => navigate(`/settings/${id}`, { replace: true });

  const { closing, close } = useOverlayClose('/');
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
  const activeSection = SECTIONS.find((s) => s.id === active);

  function badgeOf(s: SettingsSection): number | null {
    if (!stats) return null;
    if (s.badge === 'pending') return stats.counts.scrape.pending;
    // 另外两个角标暂时没有现成的接口字段，先不显示（别为它多打一次请求）
    return null;
  }

  const groups: { name: SettingsSection['group']; items: SettingsSection[] }[] = [
    { name: '管理', items: visibleSections.filter((s) => s.group === '管理') },
    { name: '我的', items: visibleSections.filter((s) => s.group === '我的') },
  ];

  return (
    <div
      data-overlay
      className={[
        'app-bg fixed inset-0 z-50 flex flex-col overflow-hidden',
        closing ? 'anim-overlay-out' : 'anim-overlay-in',
      ].join(' ')}
    >
      <header className="shrink-0 border-b border-line-weak">
        <div className="mx-auto flex h-[64px] w-full max-w-[1120px] items-center gap-2.5 px-6">
          <h2 className="text-lead font-medium">设置</h2>
          {activeSection && (
            <>
              <span className="text-cap text-ink-4">/</span>
              <span className="text-cap text-ink-3">{activeSection.label}</span>
            </>
          )}
          <span className="flex-1" />
          <button
            type="button"
            onClick={close}
            title="关闭"
            aria-label="关闭设置"
            className="flex size-8 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      </header>

      {/* 左右两栏**作为一个整体居中**（1120）。以前左栏贴着屏幕左边、内容在剩余空间里居中，
          两者之间空出两百多像素，看起来像两块不相干的东西。 */}
      <div className="flex min-h-0 flex-1 justify-center">
        <div className="flex min-h-0 w-full max-w-[1120px] px-6 max-[640px]:px-0">
          {/* 分节导航：窄屏横向 tab，桌面左栏。分组标签只在桌面显示。 */}
          <nav className="flex shrink-0 items-center gap-1 overflow-x-auto px-0 py-2 max-[700px]:px-3 min-[701px]:w-[196px] min-[701px]:flex-col min-[701px]:items-stretch min-[701px]:overflow-visible min-[701px]:pt-5 min-[701px]:pr-4">
            {groups.map((g) => (
              <div
                key={g.name}
                className="flex shrink-0 items-center gap-1 min-[701px]:mb-4 min-[701px]:flex-col min-[701px]:items-stretch min-[701px]:gap-0.5"
              >
                {g.items.length > 0 && (
                  <div className="hidden px-2.5 pb-1 text-micro tracking-[.2em] text-ink-4 uppercase min-[701px]:block">
                    {g.name}
                  </div>
                )}
                {g.items.map((s) => {
                  const badge = badgeOf(s);
                  const on = active === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSection(s.id)}
                      className={[
                        "group flex shrink-0 items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-nav whitespace-nowrap transition-colors min-[701px]:w-full",
                        on ? "bg-surface text-ink" : "text-ink-3 hover:bg-surface-hover hover:text-ink",
                      ].join(" ")}
                    >
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={1.5}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className={["ico-sm shrink-0 transition-colors", on ? "text-accent" : "text-ink-4"].join(" ")}
                      >
                        <path d={s.icon} />
                      </svg>
                      <span className="min-w-0 flex-1 truncate">{s.label}</span>
                      {badge != null && badge > 0 && (
                        <span className="shrink-0 rounded-full bg-accent-soft px-1.5 text-micro text-accent tabular-nums">
                          {badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="min-h-0 flex-1 overflow-auto px-7 py-6 max-[1024px]:px-5 max-[640px]:px-4 min-[701px]:border-l min-[701px]:border-line-weak">
            <div className="w-full max-w-[720px]">
              {activeSection && (
                <div className="mb-6">
                  <h1 className="text-xl leading-8 font-semibold tracking-[-.2px]">{activeSection.title}</h1>
                  <p className="mt-1 text-nav text-ink-3">{activeSection.desc}</p>
                </div>
              )}

              {active === "library" && <LibrarySection />}
              {active === "scrape" && (
                <>
                  {/* 顺序 = 实际流程：先定「抓什么」（插件），再定「结果落哪」（写入 / 批量） */}
                  <PluginsSection />
                  <ScrapeSection />
                </>
              )}
              {active === "requests" && <RequestsSection />}
              {active === "reports" && <ReportsSection />}
              {active === "users" && <UsersSection />}
              {active === "stats" && <StatsSection />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
