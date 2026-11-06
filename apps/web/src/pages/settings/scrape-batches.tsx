/**
 * 设置 → 刮削 → **批次列表**（一批一行，点开看这一批的逐曲明细）。
 *
 * ## 为什么按批分组
 *
 * 以前这里是一个逐曲日志的流水账：一屏几十上百行，看不出「这一批整体怎么样」，
 * 一眼望过去像服务器日志（2026-11-04 用户反馈，原话「像日志一样」）。
 * 而人真正要回答的是两个问题：
 *
 * 1. 最近这几批各刮成什么样 —— 命中多少、哪几首没刮到、各插件各命中几首；
 * 2. 某一首**为什么**没刮到 —— 那是点开这一批之后才关心的事。
 *
 * 所以：默认一屏只列批次（时间 / 总数 / 命中 / 未命中 / 跳过 / 用时），
 * 展开才去拉逐曲明细，并且**先只列没刮到的**（命中且改动正常的不占地方）。
 *
 * 2026-11-05 晚：外面那层 `bg-surface` 圆角盒去掉，改成和设置页其余部分一样的
 * 「节标题 + 分隔线」—— 一页里只有它一个带底色的块，反而显得是别处来的。
 */
import { useMemo, useState } from 'react';
import type { ScrapeBatch, ScrapeLogEntry } from '@music-robot/core';
import { Panel } from '@/components/panel.tsx';
import { api } from '@/lib/client.ts';
import { useAsync } from '@/lib/use-async.tsx';

export function ScrapeBatches({
  refreshKey,
  runningId,
}: {
  /** 变一次就重读（父组件在那批跑完之后 +1）。 */
  refreshKey: number;
  /** 正在跑的那一批 —— 它没有「用时」，标成进行中。 */
  runningId: string | null;
}) {
  const { data, error } = useAsync(() => api.jobs.scrapeBatches({ limit: 20 }), [refreshKey]);
  // 一次只展开一批：设置页里同时展开好几批会把它撑到屏幕外，也没人对着读。
  const [openId, setOpenId] = useState<string | null>(null);

  if (error) {
    return <p className="text-note text-ink-3">刮削批次读取失败：{error}</p>;
  }
  if (!data || data.items.length === 0) return null;

  return (
    <Panel title="批次" hint={`最近 ${data.items.length} 批 · 点一行看明细`}>
      <ul>
        {data.items.map((b) => (
          <BatchRow
            key={b.batch_id}
            batch={b}
            running={b.batch_id === runningId}
            open={openId === b.batch_id}
            onToggle={() => setOpenId(openId === b.batch_id ? null : b.batch_id)}
          />
        ))}
      </ul>
    </Panel>
  );
}

function BatchRow({
  batch,
  running,
  open,
  onToggle,
}: {
  batch: ScrapeBatch;
  running: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const missed = batch.failed + batch.error;
  return (
    <li className="border-b border-line-weak last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 py-2.5 text-left transition-colors hover:bg-surface-hover"
      >
        <svg
          className={
            'ico-xs shrink-0 text-ink-4 transition-transform ' + (open ? 'rotate-180' : '')
          }
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
        >
          <path d="M3.5 6 8 10.5 12.5 6" />
        </svg>
        <span className="shrink-0 text-note text-ink-2">{fmtTime(batch.started_at)}</span>
        <span className="shrink-0 text-cap text-ink-4">{batch.total} 首</span>
        <span className="shrink-0 text-cap text-ink-2">命中 {batch.done}</span>
        {missed > 0 && <span className="shrink-0 text-cap text-accent">未命中 {missed}</span>}
        {batch.skipped_busy > 0 && (
          <span className="shrink-0 text-cap text-ink-4">跳过 {batch.skipped_busy}</span>
        )}
        <span className="flex-1" />
        <span className="shrink-0 text-cap text-ink-4">
          {running ? '进行中' : fmtDuration(batch.elapsed_ms)}
        </span>
      </button>
      {open && <BatchDetail batch={batch} />}
    </li>
  );
}

/**
 * 把一段「改动」文本拆成字段名。
 *
 * 后端给的是 `改动 3 处：标题「旧」→「新」；封面已更新；…`，我们只要**字段名**做标签
 * （一眼看出改了什么），旧值新值放进 title，悬停才看。
 */
function changedFields(raw: unknown): { name: string; full: string }[] {
  if (typeof raw !== 'string' || raw.trim() === '' || raw === '无字段变化') return [];
  return raw
    .replace(/^改动 \d+ 处：/, '')
    .split('；')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((full) => {
      const name = (full.split('「')[0] ?? full).replace(/已更新$|更新$/, '').trim();
      return { name: name || full, full };
    });
}

/** 一次失败尝试压成「插件 + 一句短原因」：0.10 / 报错 / 限流。 */
function attemptChip(raw: string): { name: string; label: string; bad: boolean } {
  const at = raw.indexOf('：');
  const name = at >= 0 ? raw.slice(0, at) : raw;
  const reason = at >= 0 ? raw.slice(at + 1) : '';
  const conf = reason.match(/confidence ([\d.]+)/);
  if (conf) return { name, label: conf[1] as string, bad: false };
  if (/报错|错误/.test(reason)) return { name, label: '报错', bad: true };
  if (/限流/.test(reason)) return { name, label: '限流', bad: true };
  return { name, label: '未命中', bad: true };
}

/** 一批的逐曲明细。**默认只列没刮到的**，命中的折叠起来。 */
function BatchDetail({ batch }: { batch: ScrapeBatch }) {
  const { data, error, loading } = useAsync(
    () => api.jobs.scrapeLogs({ batch_id: batch.batch_id, limit: 1000 }),
    [batch.batch_id],
  );
  const [showHits, setShowHits] = useState(false);
  // 日志按 id 倒序入库，翻过来才是这一批的真实执行顺序。
  const items = useMemo(() => (data ? [...data.items].reverse() : []), [data]);
  // 分明三类：没刮到 / 被别的批次占着跳过 / 命中。
  // 「跳过」不是失败 —— 混进「没刮到的」里会让那个数字对不上头部那行的「未命中」（14 变 20）。
  const missed = items.filter((i) => i.outcome === 'failed' || i.outcome === 'error');
  const skipped = items.filter((i) => i.outcome === 'skipped_busy');
  const hits = items.filter((i) => i.outcome === 'done');

  /**
   * 这一批**各字段改了各几首**。
   *
   * 用户 2026-11-06：「最好能一眼看到那首歌命中了哪个插件、更改了些什么字段」——
   * 55 首命中的逐条明细太长了，所以先给一行汇总（标题 12 · 专辑 9 · 封面 30），
   * 想看具体某首再展开。顺序按次数从多到少。
   */
  const fieldStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const h of hits) {
      for (const f of changedFields(h.detail.changes)) {
        counts.set(f.name, (counts.get(f.name) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [hits]);

  return (
    <div className="border-t border-line-weak bg-black/15 px-1 py-2">
      <div className="space-y-1.5 px-3 pb-1">
        {batch.plugins.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-cap text-ink-4">
            <span>命中来自</span>
            {batch.plugins.map((p) => (
              <span key={p.name} className="rounded-xs bg-white/[.06] px-1.5 py-[1px] text-ink-3">
                {p.name} {p.hits}
              </span>
            ))}
          </div>
        )}
        {fieldStats.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-cap text-ink-4">
            <span>改动字段</span>
            {fieldStats.map(([name, n]) => (
              <span key={name} className="rounded-xs bg-white/[.06] px-1.5 py-[1px] text-ink-3">
                {name} {n}
              </span>
            ))}
          </div>
        )}
      </div>

      {loading && <p className="px-3 py-2 text-note text-ink-4">读取明细…</p>}
      {error && <p className="px-3 py-2 text-note text-accent">读取失败：{error}</p>}

      {!loading && !error && missed.length === 0 && (
        <p className="px-3 py-2 text-note text-ink-4">这一批没有未命中的曲目。</p>
      )}

      {missed.length > 0 && (
        <>
          <p className="px-3 pt-2 pb-1 text-cap text-ink-4">没刮到的 {missed.length} 首</p>
          <ul className="grid gap-x-8 min-[1200px]:grid-cols-2">
            {missed.map((l) => (
              <SongRow key={l.batch_id + l.song_id} entry={l} />
            ))}
          </ul>
        </>
      )}

      {skipped.length > 0 && (
        <>
          <p className="px-3 pt-2 pb-1 text-cap text-ink-4">
            跳过的 {skipped.length} 首（别的批次正在处理同一首，这批没抢到）
          </p>
          <ul className="grid gap-x-8 min-[1200px]:grid-cols-2">
            {skipped.map((l) => (
              <SongRow key={l.batch_id + l.song_id} entry={l} />
            ))}
          </ul>
        </>
      )}

      {hits.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setShowHits((v) => !v)}
            className="mt-1 px-3 text-note text-ink-3 underline-offset-2 transition-colors hover:text-ink hover:underline"
          >
            {showHits ? `收起命中的 ${hits.length} 首` : `显示命中的 ${hits.length} 首`}
          </button>
          {showHits && (
            <ul className="mt-1 grid gap-x-8 min-[1200px]:grid-cols-2">
              {hits.map((l) => (
                <SongRow key={l.batch_id + l.song_id} entry={l} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/**
 * 一行 = 一首歌。第一行永远是「标记 + 歌名 + 歌手」，第二行是**短标签**：
 * 命中 → 改了哪些字段；未命中 → 每个插件各一条「0.10 / 报错 / 限流」。
 * 原文（旧值新值、插件的报错长句）都进 title，悬停才看。
 */
function SongRow({ entry: l }: { entry: ScrapeLogEntry }) {
  const hit = l.outcome === 'done';
  const skipped = l.outcome === 'skipped_busy';
  const mark = hit ? '✓' : skipped ? '·' : '✕';
  const tone = hit || skipped ? 'text-ink-4' : 'text-accent';

  const fields = changedFields(l.detail.changes);
  const err = typeof l.detail.error === 'string' ? l.detail.error : '';
  /**
   * 失败明细有两个来源：`detail.attempts`（新）和 `detail.error`（旧，一条
   * 「插件：原因；插件：原因…」的长串）。后者不是"一句话错误"，拆开照样是逐插件的
   * 尝试记录 —— 不拆的话整串会挤成一颗 24 字的标签（第一版就是这么翻车的）。
   * `outcome === 'error'` 才是真的单条错误（写回文件失败），整条单独显示。
   */
  const attempts =
    Array.isArray(l.detail.attempts) && (l.detail.attempts as string[]).length > 0
      ? (l.detail.attempts as string[])
      : l.outcome === 'error'
        ? []
        : err
            .split('；')
            .map((s) => s.trim())
            .filter(Boolean);

  return (
    // **一行**，标签右对齐：左边歌名、右边「改了啥 / 每个插件的结论」，中间用 flex-1
    // 撑开。以前标签折在第二行左对齐，卡片右半边整片空着（用户：「这空间太浪费了吧」）。
    <li className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3 py-1.5">
      <span className={'shrink-0 ' + tone}>{mark}</span>
      <span className="min-w-0 max-w-[44%] truncate text-note text-ink-2">
        {l.title ?? '#' + l.song_id}
      </span>
      {l.artists && <span className="shrink-0 text-cap text-ink-4">{l.artists}</span>}
      {hit && l.plugin && (
        <span className="shrink-0 rounded-full bg-accent-soft px-2 py-[1px] text-cap text-accent">
          {l.plugin}
          {l.confidence != null ? ' ' + l.confidence.toFixed(2) : ''}
        </span>
      )}
      {skipped && <span className="shrink-0 text-cap text-ink-4">别的批次在刮</span>}

      {hit
        ? fields.length > 0 && (
            <span className="flex flex-wrap items-center gap-1.5">
              {fields.map((f) => (
                <span
                  key={f.name}
                  title={f.full}
                  className="rounded-xs bg-white/[.06] px-1.5 py-[1px] text-cap text-ink-3"
                >
                  {f.name}
                </span>
              ))}
            </span>
          )
        : (attempts.length > 0 || err !== '') && (
            <span className="flex flex-wrap items-center gap-1.5">
              {attempts.length === 0 && err !== '' && (
                <span title={err} className="rounded-xs bg-accent-soft px-1.5 py-[1px] text-cap text-accent">
                  {err.length > 40 ? err.slice(0, 40) + '…' : err}
                </span>
              )}
              {attempts.map((a) => {
                const chip = attemptChip(a);
                return (
                  <span
                    key={a}
                    title={a}
                    className={[
                      'rounded-xs px-1.5 py-[1px] text-cap',
                      chip.bad ? 'bg-accent-soft text-accent' : 'bg-white/[.06] text-ink-3',
                    ].join(' ')}
                  >
                    <span className="text-ink-4">{chip.name}</span> {chip.label}
                  </span>
                );
              })}
            </span>
          )}
    </li>
  );
}

/** Unix 毫秒 → 本地时间（`HH:MM`；跨天带 `MM-DD`）。 */
function fmtTime(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  if (d.toDateString() === now.toDateString()) return hm;
  return (
    String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' + hm
  );
}

/** 毫秒 → 「3 分 26 秒」。批次用时的量级是分钟，不需要更细。 */
function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + ' 秒';
  return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
}
