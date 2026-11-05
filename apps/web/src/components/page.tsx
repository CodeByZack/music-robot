import { useRef, type ReactNode } from 'react';
import { useScrollMemory } from '@/lib/scroll-memory.ts';

/**
 * 页面骨架：滚动容器 + 统一留白。
 *
 * 2026-11-05：**不再限制内容最大宽度、也不居中** —— 页面铺满整屏。
 * 之前是 `max-w-[1440px] mx-auto`，在大屏上左右各留两百多像素，
 * 用户反馈「不要居中，就按整页放」。
 *
 * `pb-32` 是给悬浮播放条留的位置（它 `absolute` 浮在内容上，不占布局）。
 */
export function Page({ children }: { children: ReactNode }) {
  // 后退回来时把滚动位置还回去（见 lib/scroll-memory.ts）
  const ref = useRef<HTMLDivElement>(null);
  useScrollMemory(ref);

  return (
    <div
      ref={ref}
      className="min-h-0 flex-1 overflow-auto px-6 pt-1 pb-32 max-[1024px]:px-5 max-[640px]:px-3.5"
    >
      <div className="w-full">{children}</div>
    </div>
  );
}
