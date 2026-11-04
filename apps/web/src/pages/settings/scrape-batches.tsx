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
 */
import { useMemo, useState } from 'react';
import type { ScrapeBatch, ScrapeLogEntry } from '@music-robot/core';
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

  if (error) return <p className="mt-4 text-xs text-ink-3">刮削批次读取失败：{error}</p>;
  if (!data || data.items.length === 0) return null;

  return (
    <div className="mt-4 rounded-md bg-surface">
      <div className="flex items-baseline gap-2 px-4 py-3">
        <span className="text-nav text-ink-2">刮削批次</span>
        <span className="text-xs text-ink-4">最近 {data.items.length} 批 · 点一行看明细</span>
      </div>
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
    </div>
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
    <li className="border-t border-line-weak">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-surface-hover"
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
        <span className="shrink-0 text-xs text-ink-4">{batch.total} 首</span>
        <span className="shrink-0 text-xs text-ink-2">命中 {batch.done}</span>
        {missed > 0 && <span className="shrink-0 text-xs text-accent">未命中 {missed}</span>}
        {batch.skipped_busy > 0 && (
          <span className="shrink-0 text-xs text-ink-4">跳过 {batch.skipped_busy}</span>
        )}
        <span className="flex-1" />
        <span className="shrink-0 text-xs text-ink-4">
          {running ? '进行中' : fmtDuration(batch.elapsed_ms)}
        </span>
      </button>
      {open && <BatchDetail batch={batch} />}
    </li>
  );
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

  return (
    <div className="border-t border-line-weak bg-black/15 pb-2">
      {batch.plugins.length > 0 && (
        <p className="px-4 pt-2 text-xs text-ink-4">
          {'命中来自：'}
          {batch.plugins.map((p) => `${p.name} ${p.hits}`).join(' · ')}
        </p>
      )}

      {loading && <p className="px-4 py-3 text-xs text-ink-4">读取明细…</p>}
      {error && <p className="px-4 py-3 text-xs text-accent">读取失败：{error}</p>}

      {!loading && !error && missed.length === 0 && (
        <p className="px-4 py-3 text-xs text-ink-4">这一批没有未命中的曲目。</p>
      )}

      {missed.length > 0 && (
        <>
          <p className="px-4 pt-2 pb-1 text-xs text-ink-4">没刮到的 {missed.length} 首</p>
          <ul>
            {missed.map((l) => (
              <SongRow key={l.batch_id + l.song_id} entry={l} />
            ))}
          </ul>
        </>
      )}

      {skipped.length > 0 && (
        <>
          <p className="px-4 pt-2 pb-1 text-xs text-ink-4">
            跳过的 {skipped.length} 首（别的批次正在处理同一首，这批没抢到）
          </p>
          <ul>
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
            className="mt-1 px-4 text-xs text-ink-3 underline-offset-2 transition-colors hover:text-ink hover:underline"
          >
            {showHits ? `收起命中的 ${hits.length} 首` : `显示命中的 ${hits.length} 首`}
          </button>
          {showHits && (
            <ul className="mt-1">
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

function SongRow({ entry: l }: { entry: ScrapeLogEntry }) {
  // 失败原因：写库/插件出错用 error，没到阈值用 attempts（每个插件为什么被排除）。
  const reason =
    typeof l.detail.error === 'string'
      ? l.detail.error
      : Array.isArray(l.detail.attempts)
        ? (l.detail.attempts as string[]).join('；')
        : '';
  const changes = typeof l.detail.changes === 'string' ? l.detail.changes : '';
  // 一行一句话，长的那句截断（鼠标悬停看全文）—— 一行多高取决于屏幕宽度，不取决于文案长短。
  const detail = changes || reason;
  const mark = l.outcome === 'done' ? '✓' : l.outcome === 'skipped_busy' ? '·' : '✕';
  const tone =
    l.outcome === 'done' ? 'text-ink-4' : l.outcome === 'skipped_busy' ? 'text-ink-4' : 'text-accent';

  return (
    <li className="px-4 py-1">
      <div className="flex items-baseline gap-2 text-xs">
        <span className={'shrink-0 ' + tone}>{mark}</span>
        <span className="min-w-0 truncate text-ink-2">{l.title ?? '#' + l.song_id}</span>
        {l.artists && <span className="shrink-0 text-ink-4">{l.artists}</span>}
        <span className="flex-1" />
        {l.plugin && (
          <span className="shrink-0 text-ink-4">
            {l.plugin}
            {l.confidence != null ? ' ' + l.confidence.toFixed(2) : ''}
          </span>
        )}
        {l.outcome === 'skipped_busy' && <span className="shrink-0 text-ink-4">跳过</span>}
      </div>
      {detail && (
        <div className="mt-0.5 truncate pl-4 text-xs text-ink-4" title={detail}>
          {detail}
        </div>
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
