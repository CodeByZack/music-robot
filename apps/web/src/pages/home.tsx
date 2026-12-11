import { useCallback, useMemo } from 'react';
import { Link } from 'react-router';
import type { HistoryPage, Page as PageOf, Song } from '@music-robot/core';
import Cover from '@/components/cover.tsx';
import { Page } from '@/components/page.tsx';
import { Stat } from '@/components/stat.tsx';
import { SectionHeader } from '@/components/page-header.tsx';
import { GridSkeleton } from '@/components/skeleton.tsx';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { usePlayer } from '@/lib/player.tsx';
import { useSession } from '@/lib/session.tsx';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';
import { fmtDuration } from '@/pages/stats.tsx';

/**
 * 首页。三段：
 *
 * 1. **数据统计** —— 最近 30 天的四个数字（播放次数 / 累计收听 / 听过的歌 / 有播放的天数）。
 *    2026-11-06 之前的「继续收听」大卡换成了它：那张卡只能说「上次听了哪首」，
 *    而老数据本来就在，一行数字信息量更大。（断点续播服务端没有，2026-10-16 移除；
 *    2026-11-06 起只在浏览器里存「当前这一场」，见 lib/player.tsx —— 所以这里没有
 *    「听了一半」的进度可画，也就干脆不画。）
 * 2. **最近添加** —— 网格（auto-fill，和专辑 / 歌手 / 歌单页同一个模板）
 * 3. **最近播放** —— 紧凑表格（带小封面），同一首歌只留最近一次
 */


/**
 * 按时段问好。
 *
 * 2026-12-11 用户反馈：这句一直是「晚上好」—— 之前确实是写死的字符串。
 * 分档按中文习惯来，凌晨（0–5）单独一档，别把半夜也叫「早上好」。
 */
function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 5) return '夜深了';
  if (h < 9) return '早上好';
  if (h < 11) return '上午好';
  if (h < 13) return '中午好';
  if (h < 18) return '下午好';
  if (h < 23) return '晚上好';
  return '夜深了';
}

export default function HomePage() {
  const { user } = useSession();
  const player = usePlayer();
  // 12 张：宽屏上一行能排 8~10 个，6 张会剩下空轨道（右边空一片）。
  const recent = useCallback(() => api.library.list({ page_size: 12 }), []);
  // 多要一些行：下面按歌曲去重之后还要凑够 6 行（同一首连听几遍很常见）
  const history = useCallback(() => api.history.list({ limit: 30 }), []);
  // 带缓存键：从播放页切回来时**先用上次的结果渲染**，别先闪一屏骨架
  // （用户 2026-12-11：「首页所有图片都会刷一下」）。后台照常重取。
  const rec = useAsync<PageOf<Song>>(recent, [], 'home:recent');
  const hist = useAsync<HistoryPage>(history, [], 'home:history');

  /**
   * 「最近播放」按**歌曲**去重，保留最近那一次。
   *
   * 一次播放 = 一条历史（统计要用，不能合），所以同一首歌连听三遍这里就是三行一模一样的
   * —— 用户 2026-11-06 截图问「怎么出现三条记录了」。这块回答的是「最近听过哪些歌」，
   * 重复只是噪音；播放次数归「播放统计」。
   */
  const played = useMemo(() => {
    const seen = new Set<number>();
    const out: Song[] = [];
    for (const item of hist.data?.items ?? []) {
      const s = item.song;
      if (!s || seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(s);
    }
    return out;
  }, [hist.data]);
  const added = rec.data?.items ?? [];

  /**
   * 首页顶部的**数据统计**（最近 30 天的四项）。
   *
   * 2026-11-06：原来的「继续收听」大卡换成了这块 —— 那张卡只能告诉你「上次听了哪首」，
   * 而我们本来就有完整的播放记录；一行四个数字比一张 96px 封面更有信息量，
   * 也不用再为「没有进度条」编一句假的时间。详细榜单去「播放统计」。
   */
  const tz = -new Date().getTimezoneOffset();
  const stat = useAsync(
    () => api.history.stats({ days: 30, top: 1, tz_offset_minutes: tz }),
    [tz],
    // 缓存键带时区：同一份数据在不同时区下「最近 30 天」的切法不一样
    'home:stats:' + tz,
  );
  const totals = stat.data?.totals;
  const activeDays = stat.data?.daily?.length ?? 0;

  return (
    <Page>
      <div className="pt-4 pb-5">
        <h1 className="text-2xl leading-8 font-semibold tracking-[-.2px] max-[640px]:text-xl">
          {user ? `${user.username}，${greeting()}` : greeting()}
        </h1>
        <div className="mt-1 text-sm text-muted-foreground">
          {rec.data ? `${rec.data.total} 首歌曲` : '读取中…'}
          {hist.data ? ` · 听过 ${hist.data.total} 次` : ''}
        </div>
      </div>

      {rec.error && <ErrorNote message={rec.error} />}

      {/* ① 数据统计（最近 30 天，四项一行） */}
      <section className="mb-9">
        <SectionHeader
          title="数据统计"
          // 口径只写一次，挂在标题右边 —— 每格下面各挂一句（「只含已上报时长的播放」
          // 「最近 30 天内」）太啰嗦，用户 2026-11-06 说「文字描述不用太多」。
          action={
            <span className="flex items-center gap-3 text-xs text-foreground/40">
              <span>最近 30 天</span>
              <Link
                to="/settings/stats"
                className="text-muted-foreground transition-colors hover:text-foreground"
              >
                详细统计
              </Link>
            </span>
          }
        />
        <div className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-xl border border-border/60 bg-card px-5 py-4 min-[900px]:grid-cols-4">
          <Stat label="播放次数" value={totals ? String(totals.plays) : '—'} unit="次" />
          <Stat label="累计收听" value={totals ? fmtDuration(totals.listened_ms) : '—'} />
          <Stat label="听过的歌" value={totals ? String(totals.songs) : '—'} unit="首" />
          <Stat label="听歌天数" value={stat.data ? String(activeDays) : '—'} unit="天" />
        </div>
      </section>

      {/* ② 最近添加 */}
      <section className="mb-9">
        <SectionHeader
          title="最近添加"
          action={
            <Link to="/library" className="text-xs text-muted-foreground transition-colors hover:text-foreground">
              查看全部
            </Link>
          }
        />
        {rec.initialLoading ? (
          <GridSkeleton count={6} />
        ) : (
          // 与专辑 / 歌单 / 歌手页同一个网格模板。以前这里写死 6 列，结果封面比别的页面还大
          // （2026-11-06 用户：图片有点大了，对比着看的话）。
          <div className="grid gap-x-4 gap-y-6 [grid-template-columns:repeat(auto-fill,minmax(144px,1fr))]">
            {added.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => player.playList(added, added.indexOf(s))}
                className="group min-w-0 text-left"
                title={`${s.title ?? '（无标题）'} — ${s.artists ?? '（未知歌手）'}`}
              >
                <Cover
                  id={s.id}
                  className="aspect-square w-full"
                  rounded="rounded-lg"
                  glyphClass="text-3xl"
                  label={s.album ?? s.title ?? ''}
                />
                <div className="mt-2.5 overflow-hidden text-sm font-medium text-ellipsis whitespace-nowrap group-hover:text-primary">
                  {s.title ?? '（无标题）'}
                </div>
                <div className="overflow-hidden text-xs leading-5 text-ellipsis whitespace-nowrap text-muted-foreground">
                  {s.artists ?? '（未知歌手）'}
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* ③ 最近播放 */}
      <section>
        <SectionHeader
          title="最近播放"
          action={
            <Link to="/settings/stats" className="text-xs text-muted-foreground transition-colors hover:text-foreground">
              播放统计
            </Link>
          }
        />
        {hist.initialLoading ? (
          <GridSkeleton count={3} />
        ) : played.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">
            还没有播放记录。去<Link to="/library" className="text-primary"> 音乐库 </Link>点一首试试。
          </p>
        ) : (
          <SongTable songs={played.slice(0, 6)} showAlbum />
        )}
      </section>
    </Page>
  );
}
