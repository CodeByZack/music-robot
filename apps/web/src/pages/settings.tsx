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
  /** 仅管理员可见（普通用户点进去只会看到 403 文案，干脆不给这一项）。 */
  adminOnly?: boolean;
  /** 左栏角标：从 `GET /api/library/stats` 取哪个数字。 */
  badge?: 'pending';
}

const SECTIONS: SettingsSection[] = [
  {
    id: 'library',
    label: '音乐库',
    desc: '曲库在哪、什么时候扫。',
    adminOnly: true,
  },
  {
    id: 'scrape',
    label: '刮削',
    desc: '插件怎么抓，结果落到哪。',
    adminOnly: true,
    badge: 'pending',
  },
  {
    id: 'requests',
    label: '点歌请求',
    desc: '搜不到的歌，用户可以在这里提。',
  },
  {
    id: 'reports',
    label: '问题标记',
    desc: '用户报上来的信息问题。改好回这里点完成。',
    adminOnly: true,
  },
  {
    id: 'users',
    label: '用户管理',
    desc: '账号与角色。',
    adminOnly: true,
  },
  {
    id: 'stats',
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
  const activeSection = SECTIONS.find((s) => s.id === active);

  function badgeOf(s: SettingsSection): number | null {
    if (!stats || s.badge !== 'pending') return null;
    return stats.counts.scrape.pending;
  }

  return (
    <div
      data-overlay
      className="app-bg fixed inset-0 z-50 flex flex-col overflow-hidden"
    >
      {/* 标题栏通栏（`设置 / 分节` 靠左、关闭靠右）：它是「窗口」的一部分，
          不跟着下面那块 1040 的工作区一起居中。 */}
      <header className="shrink-0 border-b border-line-weak">
        <div className="flex h-[56px] w-full items-center gap-2.5 px-6">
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

      {/* 左栏 + 内容**作为一个整体**居中。以前左栏贴屏幕左边、内容在剩余空间里
          撑满，两者之间没有共同的对齐线，看哪都散。 */}
      <div className="flex min-h-0 flex-1 justify-center">
        {/* 窄屏：导航变成内容**上方**的一条横向 tab。以前是同一个 flex 行里的兄弟，
            而 tab 又 `shrink-0` —— 520px 下导航占走 600px，正文被挤成一字一行。 */}
        <div className="flex min-h-0 w-full max-w-[1040px] flex-col px-6 max-[640px]:px-0 min-[701px]:flex-row">
          {/* 分节导航：窄屏横向 tab，桌面左栏。 */}
          <nav className="flex shrink-0 items-center gap-1 overflow-x-auto px-0 py-2 max-[700px]:w-full max-[700px]:px-4 min-[701px]:w-[184px] min-[701px]:flex-col min-[701px]:items-stretch min-[701px]:gap-0.5 min-[701px]:overflow-visible min-[701px]:pt-5 min-[701px]:pr-5">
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
                    'flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left text-nav whitespace-nowrap transition-colors min-[701px]:w-full',
                    on ? 'bg-surface font-medium text-ink' : 'text-ink-3 hover:bg-surface-hover hover:text-ink',
                  ].join(' ')}
                >
                  <span className="min-w-0 flex-1 truncate">{s.label}</span>
                  {badge != null && badge > 0 && (
                    <span className="shrink-0 rounded-full bg-accent-soft px-1.5 text-micro text-accent tabular-nums">
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="min-h-0 flex-1 overflow-auto py-6 pr-0 pl-8 max-[1024px]:pl-6 max-[700px]:pl-4 max-[640px]:pr-4 min-[701px]:border-l min-[701px]:border-line-weak">
            <div className="w-full pb-12">
              {activeSection && (
                <div className="mb-7">
                  <h1 className="text-2xl leading-8 font-semibold tracking-[-.2px]">
                    {activeSection.title ?? activeSection.label}
                  </h1>
                  <p className="mt-1 text-nav text-ink-4">{activeSection.desc}</p>
                </div>
              )}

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
