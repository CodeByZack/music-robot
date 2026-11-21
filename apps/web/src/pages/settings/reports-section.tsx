/**
 * 设置 → 「问题标记」（**仅 admin**）。
 *
 * 用户看到歌曲信息不对就点一下、留一句话；这里就是他们留下的那些话。
 * 处理方式是「管理员自己去标签编辑页改好，回来点完成」—— 所以这里**没有**
 * 「一键修正」，也不该有：改哪个字段、改成什么，只有人知道。
 *
 * 2026-11-05 晚：面板标题（「待处理的问题标记」）删掉 —— 页面标题已经是「问题标记」，
 * 节说明也写了「改好回这里点完成」，那两行只是把同一句话说了两遍。底部那句
 * 「改歌请去曲目详情 → 编辑歌曲信息」挪进了页面说明。
 */
import { useCallback, useState } from 'react';
import type { ReportRow } from '@music-robot/core';
import { Panel, PanelAlert, PanelButton, PanelState, TableHead, TableRow } from '@/components/panel.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

export function ReportsSection() {
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // 后端 limit 上限就是 200；不显式要的话默认只给 50 条，积压超过 50 条时列表会「少一截」。
  const list = useAsync(
    useCallback(() => api.reports.list({ status: 'open', limit: 200 }), []),
    [],
  );
  const toast = useToast();

  async function done(id: number) {
    setBusy(id);
    setErr(null);
    try {
      await api.reports.markDone(id);
      toast('已标记完成');
      list.reload();
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  const items = list.data?.items ?? [];

  return (
    <>
      {err && <PanelAlert>{err}</PanelAlert>}
      <Panel>
        {list.initialLoading ? (
          <PanelState>读取中…</PanelState>
        ) : items.length === 0 ? (
          <PanelState>没有待处理的标记</PanelState>
        ) : (
          <>
            <TableHead>
              <span className="min-w-0 flex-1">歌曲</span>
              <span className="min-w-0 flex-1 max-[900px]:hidden">说明</span>
              <span className="w-[170px] shrink-0 max-[1100px]:hidden">上报</span>
              <span className="w-[64px] shrink-0 text-right">操作</span>
            </TableHead>
            {items.map((row: ReportRow) => (
              <TableRow key={row.report.id}>
                <div className="min-w-0 flex-1">
                  <span className="block truncate text-base text-foreground">
                    {row.song?.title ?? '（歌曲已删除）'}
                  </span>
                  <span className="block truncate text-xs text-foreground/40">
                    {row.song?.artists ?? ''}
                  </span>
                </div>
                <span className="min-w-0 flex-1 truncate text-sm text-foreground/70 max-[900px]:hidden">
                  {row.report.note ?? '（没写说明）'}
                </span>
                <span className="w-[170px] shrink-0 truncate text-xs text-foreground/40 max-[1100px]:hidden">
                  {row.user?.username ?? '未知用户'} ·{' '}
                  {new Date(row.report.created_at).toLocaleString('zh-CN')}
                </span>
                <span className="flex w-[64px] shrink-0 justify-end">
                  <PanelButton
                    onClick={() => done(row.report.id)}
                    disabled={busy === row.report.id}
                    className="h-8 px-3"
                  >
                    {busy === row.report.id ? '处理中…' : '完成'}
                  </PanelButton>
                </span>
              </TableRow>
            ))}
          </>
        )}
      </Panel>
    </>
  );
}
