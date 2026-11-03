import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { Job } from '@music-robot/core';
import { api } from '@/lib/client.ts';
import { useSession } from '@/lib/session.tsx';

/**
 * 侧边栏底部的**全局刮削指示器**。
 *
 * 只回答一个问题：现在有没有在刮、刮到几了。细节（哪个插件、改了哪些字段、
 * 为什么失败）在 设置 → 音乐库 → 刮削 那一节看，这里刻意不展开。
 *
 * 数据来自已有的 `GET /api/jobs`，2 秒轮询；页面不可见时跳过这一拍。
 * 普通用户看不到：该接口是 admin-only，403 直接吞掉。
 */
export function ScrapeIndicator({ rail }: { rail: boolean }) {
  const { user } = useSession();
  const [job, setJob] = useState<Job | null>(null);
  const [done, setDone] = useState<{ ok: number; total: number } | null>(null);

  useEffect(() => {
    if (user?.role !== 'admin') return;
    let alive = true;
    let wasRunning = false;

    const tick = async () => {
      if (document.hidden) return;
      try {
        const { items } = await api.jobs.list();
        const running = items.find((j) => j.kind === 'scrape' && j.status === 'running');
        if (!alive) return;
        if (running) {
          wasRunning = true;
          setJob(running);
          setDone(null);
        } else {
          setJob(null);
          if (wasRunning) {
            wasRunning = false;
            const last = items.find((j) => j.kind === 'scrape');
            if (last) setDone({ ok: last.done, total: last.total });
          }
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

  const total = job?.total ?? 0;
  const finished = (job?.done ?? 0) + (job?.failed ?? 0) + (job?.skipped ?? 0);
  const pct = total > 0 ? Math.round((finished / total) * 100) : 0;

  return (
    <Link
      to="/settings"
      title={job ? '刮削中，点击看详情' : '刮削刚结束'}
      className={['mb-2 block rounded-md px-2 py-2 transition-colors hover:bg-surface-hover', rail ? 'text-center' : ''].join(' ')}
    >
      {job ? (
        <>
          <span className="block truncate text-note text-ink-2">
            {rail ? finished : `刮削中 ${finished}/${total || '?'}`}
          </span>
          <span className="mt-1 block h-[3px] overflow-hidden rounded-full bg-white/12">
            <i
              className="block h-full rounded-full bg-accent transition-[width] duration-500"
              style={{ width: total > 0 ? `${pct}%` : '12%' }}
            />
          </span>
        </>
      ) : (
        <span className="block truncate text-note text-ink-3">
          {rail ? '✓' : `✓ 刮削完成 ${done!.ok}/${done!.total}`}
        </span>
      )}
    </Link>
  );
}
