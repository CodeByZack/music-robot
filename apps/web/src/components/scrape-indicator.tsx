import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { Job } from '@music-robot/core';
import { api } from '@/lib/client.ts';
import { useSession } from '@/lib/session.tsx';
import { useSidebar } from '@/components/ui/sidebar.tsx';

/**
 * 侧边栏底部的**活动指示器**：扫描与刮削共用一条。
 *
 * 只回答一个问题：现在有没有重活在跑、跑到几了。细节（哪个插件、改了哪些字段、
 * 为什么失败）在 设置 → 音乐库 那一节看，这里刻意不展开。
 *
 * 为什么扫描也放进来：定时扫描每 15 分钟自己跑一次，以前只在设置页里能看到进度 ——
 * 用户在曲库页看到列表不动，不知道后台正在入库。两个任务本来也**互斥**
 * （都有单例锁），所以一条就够，不需要两支进度条抢位置。
 *
 * 数据来自 `GET /api/jobs`，2 秒轮询；页面不可见时跳过这一拍。
 * 普通用户看不到：该接口是 admin-only，403 直接吞掉。
 */
export function ScrapeIndicator({ rail }: { rail: boolean }) {
  const { user } = useSession();
  // 窄屏抽屉里跟着主导航放大一号（2026-12-11 用户：「侧边栏的字太小了」）
  const { isMobile } = useSidebar();
  const sizeCls = isMobile ? 'text-base' : 'text-sm';
  const [job, setJob] = useState<Job | null>(null);
  const [done, setDone] = useState<{ kind: Job['kind']; ok: number; total: number } | null>(null);

  useEffect(() => {
    if (user?.role !== 'admin') return;
    let alive = true;
    const wasRunning: Record<string, boolean> = {};

    const tick = async () => {
      if (document.hidden) return;
      try {
        const { items } = await api.jobs.list();
        if (!alive) return;
        // 扫描优先显示：它决定「列表里有没有歌」，比补元数据更该被看见。
        const running =
          items.find((j) => j.kind === 'scan' && j.status === 'running') ??
          items.find((j) => j.kind === 'scrape' && j.status === 'running');
        if (running) {
          wasRunning[running.kind] = true;
          setJob(running);
          setDone(null);
          return;
        }
        setJob(null);
        for (const kind of ['scan', 'scrape'] as const) {
          if (!wasRunning[kind]) continue;
          wasRunning[kind] = false;
          const last = items.find((j) => j.kind === kind);
          if (last) setDone({ kind, ok: last.done, total: last.total });
        }
      } catch {
        /* 非管理员 / 网络抖动：静默，指示器不该制造噪音 */
      }
    };

    tick();
    const timer = setInterval(tick, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [user?.role]);

  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), 3000);
    return () => clearTimeout(t);
  }, [done]);

  if (!job && !done) return null;

  const label = job?.kind === 'scan' ? '扫描' : '刮削';
  const total = job?.total ?? 0;
  const finished = (job?.done ?? 0) + (job?.failed ?? 0) + (job?.skipped ?? 0);
  const pct = total > 0 ? Math.round((finished / total) * 100) : 0;

  return (
    <Link
      to="/settings"
      title={job ? `${label}中，点击看详情` : `${done?.kind === 'scan' ? '扫描' : '刮削'}刚结束`}
      className={[
        'mb-2 block rounded-md px-2 py-2 transition-colors hover:bg-accent',
        rail ? 'text-center' : '',
      ].join(' ')}
    >
      {job ? (
        <>
          <span className={['block truncate text-foreground/70', sizeCls].join(' ')}>
            {rail ? finished : `${label}中 ${finished}/${total || '?'}`}
          </span>
          <span className="mt-1 block h-[3px] overflow-hidden rounded-full bg-foreground/12">
            <i
              className="block h-full rounded-full bg-primary transition-[width] duration-500"
              style={{ width: total > 0 ? `${pct}%` : '12%' }}
            />
          </span>
        </>
      ) : (
        <span className={['block truncate text-muted-foreground', sizeCls].join(' ')}>
          {rail ? '✓' : `✓ ${done!.kind === 'scan' ? '扫描' : '刮削'}完成 ${done!.ok}/${done!.total}`}
        </span>
      )}
    </Link>
  );
}
