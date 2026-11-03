import { useEffect, useState } from 'react';
import type { Job } from '@music-robot/core';
import { api } from '@/lib/client.ts';

/**
 * 后台任务的进度显示。**两处共用**（扫描 / 刮削），抽出来是因为 2026-10-16 把「刮削」
 * 从「音乐库」搬去了它自己的分节 —— 与其抄一份，不如让两节引用同一份。
 */

/** 轮询一个后台任务直到它离开 running。 */
export function useJobPoll() {
  const [job, setJob] = useState<Job | null>(null);
  useEffect(() => {
    if (!job || job.status !== 'running') return;
    const kind = job.kind;
    const batchId = job.batch_id;
    const t = setInterval(async () => {
      try {
        const next =
          kind === 'scan' ? await api.jobs.scan(batchId) : await api.jobs.scrape(batchId);
        setJob(next);
      } catch {
        /* 轮询失败不打断页面，下一次再试 */
      }
    }, 1000);
    return () => clearInterval(t);
  }, [job]);
  return [job, setJob] as const;
}

/** 进度条 + 一行计数。`kind` 决定文案用「扫描」还是「刮削」。 */
export function Progress({ job }: { job: Job }) {
  // 扫描是流式遍历目录的，开始前不知道总数 → total=0。
  // 这时不能画 0% 的条（看着像卡死），改成不确定态。
  const known = job.total > 0;
  const pct = known ? Math.round(((job.done + job.failed + job.skipped) / job.total) * 100) : 0;
  const verb = job.kind === 'scan' ? '扫描' : '刮削';
  // ⚠️ 别写成「扫描中（已完成）」那种拼凑 —— 跑完之后还带「中」是自相矛盾的
  const label = job.status === 'running' ? `${verb}中` : job.status === 'done' ? `${verb}完成` : `${verb}失败`;
  return (
    <div className="mt-4 border-t border-line pt-4">
      <div className="flex items-baseline gap-2.5">
        <b className="text-sm">{label}</b>
        <span className="text-note text-ink-3">
          {known
            ? `${job.done} 成功 · ${job.failed} 失败 · ${job.skipped} 跳过 / 共 ${job.total}`
            : `已扫描 ${job.done} 首 · ${job.failed} 失败 · 总数待定`}
        </span>
      </div>
      <div className="my-3 h-1.5 overflow-hidden rounded-full bg-white/12">
        {known ? (
          <i className="block h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
        ) : (
          <i className="block h-full w-1/3 rounded-full bg-accent [animation:mr-indeterminate_1.2s_ease-in-out_infinite]" />
        )}
      </div>
      {job.message && <div className="text-note text-ink-3">{job.message}</div>}
    </div>
  );
}
