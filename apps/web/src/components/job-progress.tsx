import { useCallback, useEffect, useState } from 'react';
import type { Job, JobKind } from '@music-robot/core';
import { api } from '@/lib/client.ts';
import { Progress as ProgressBar } from '@/components/ui/progress.tsx';

/**
 * 后台任务的进度显示（扫描 / 刮削共用）。
 *
 * 扫描是流式遍历目录的，开始前不知道总数（total=0）：
 * 这时不能画 0%（看着像卡死），要用 Progress 的不确定态（value=null）。
 */
export function useJobPoll(kind: JobKind) {
  const [job, setJob] = useState<Job | null>(null);

  /**
   * 接管「已经在跑」的那一批。
   *
   * 为什么需要：进度只存在组件的 useState 里，切到别的页面会随组件卸载一起丢掉；
   * 切回来后再点「开始」就撞上后端的单例锁（409）。GET /api/jobs 里带着运行中
   * 批次的 batch_id 与实时计数，直接接过来就能续上轮询。
   */
  const resume = useCallback(async () => {
    try {
      const { items } = await api.jobs.list();
      const active = items.find((item) => item.kind === kind && item.status === 'running');
      if (!active) return false;
      setJob(active);
      return true;
    } catch {
      /* 接管失败交给调用方决定要不要报错 */
      return false;
    }
  }, [kind]);

  // 挂载就接管一次：刷新页面、切路由回来都能自动把进度条接上
  useEffect(() => {
    void resume();
  }, [resume]);

  useEffect(() => {
    if (!job || job.status !== 'running') return;
    const batchId = job.batch_id;
    const jobKind = job.kind;
    const t = setInterval(async () => {
      try {
        const next =
          jobKind === 'scan' ? await api.jobs.scan(batchId) : await api.jobs.scrape(batchId);
        setJob(next);
      } catch {
        /* 轮询失败不打断页面，下一次再试 */
      }
    }, 1000);
    return () => clearInterval(t);
  }, [job]);

  return [job, setJob, resume] as const;
}

/** 进度条 + 一行计数。`kind` 决定文案用「扫描」还是「刮削」。 */
export function Progress({ job }: { job: Job }) {
  const known = job.total > 0;
  const pct = known ? Math.round(((job.done + job.failed + job.skipped) / job.total) * 100) : null;
  const verb = job.kind === 'scan' ? '扫描' : '刮削';
  const label = job.status === 'running' ? `${verb}中` : job.status === 'done' ? `${verb}完成` : `${verb}失败`;
  return (
    <div className="mt-4 border-t border-border pt-4">
      <div className="flex items-baseline gap-2.5">
        <b className="text-sm">{label}</b>
        <span className="text-sm text-muted-foreground">
          {known
            ? `${job.done} 成功 · ${job.failed} 失败 · ${job.skipped} 跳过 / 共 ${job.total}`
            : `已扫描 ${job.done} 首 · ${job.failed} 失败 · 总数待定`}
        </span>
      </div>
      <ProgressBar
        value={pct}
        className={[
          'my-3 block gap-0',
          '[&_[data-slot=progress-track]]:h-1.5',
          'data-[indeterminate]:[&_[data-slot=progress-indicator]]:w-1/3',
          'data-[indeterminate]:[&_[data-slot=progress-indicator]]:animate-[mr-indeterminate_1.2s_ease-in-out_infinite]',
        ].join(' ')}
      />
      {job.message && <div className="text-sm text-muted-foreground">{job.message}</div>}
    </div>
  );
}
