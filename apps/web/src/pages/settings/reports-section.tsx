/**
 * 设置 → 「问题标记」（**仅 admin**）。
 *
 * 用户看到歌曲信息不对就点一下、留一句话；这里就是他们留下的那些话。
 * 处理方式是「管理员自己去标签编辑页改好，回来点完成」—— 所以这里**没有**
 * 「一键修正」，也不该有：改哪个字段、改成什么，只有人知道。
 */
import { useCallback, useState } from 'react';
import type { ReportRow } from '@music-robot/core';
import { Panel } from '@/components/panel.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

export function ReportsSection() {
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const list = useAsync(useCallback(() => api.reports.list({ status: 'open' }), []));

  async function done(id: number) {
    setBusy(id);
    setErr(null);
    try {
      await api.reports.markDone(id);
      list.reload();
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {err && (
        <p className="mb-4 rounded-md bg-accent-soft px-4 py-3 text-note text-accent">{err}</p>
      )}
      <Panel title="待处理的问题标记">
        {list.loading && <p className="py-8 text-center text-nav text-ink-4">读取中…</p>}
        {!list.loading && (list.data?.items.length ?? 0) === 0 && (
          <p className="py-8 text-center text-nav text-ink-4">没有待处理的标记</p>
        )}
        {(list.data?.items ?? []).map((row: ReportRow) => (
          <div key={row.report.id} className="flex items-start gap-3 border-b border-line py-3 last:border-0">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <b className="text-sm text-ink">{row.song?.title ?? '（歌曲已删除）'}</b>
                <span className="text-note text-ink-3">{row.song?.artists?.join(' / ') ?? ''}</span>
              </div>
              <p className="mt-1 text-note text-ink-2">{row.report.note ?? '（没写说明）'}</p>
              <p className="mt-0.5 text-micro text-ink-4">
                {row.user?.username ?? '未知用户'} ·
                {' '}
                {new Date(row.report.created_at).toLocaleString('zh-CN')}
              </p>
            </div>
            <button
              onClick={() => done(row.report.id)}
              disabled={busy === row.report.id}
              className="h-8 shrink-0 rounded-full bg-surface px-3 text-note text-ink-2 transition-colors hover:bg-surface-hover disabled:opacity-40"
            >
              {busy === row.report.id ? '处理中…' : '完成'}
            </button>
          </div>
        ))}
      </Panel>
      <p className="mt-3 text-micro leading-4 text-ink-4">
        改歌请去曲目详情 → 编辑标签；改完回来点「完成」即可。
      </p>
    </>
  );
}
