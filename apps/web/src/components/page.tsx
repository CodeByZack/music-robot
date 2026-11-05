import type { ReactNode } from 'react';

/**
 * 页面骨架：滚动容器 + 统一留白 + 最大宽度。
 *
 * 以前每个页面自己写 \`flex-1 overflow-auto px-5 pt-2 pb-32\`，padding 还不一致
 * （pt-1.5 / pt-2），改一处漏一处。现在所有常规页面都套这一个 ——
 * 新页面忘了改留白这种问题从此不存在。
 *
 * 为什么有最大宽度：1440px 以上一行会拉到两三千像素，表格扫起来眼睛要横跨整个屏幕。
 * 内容居中之后，超宽屏上下留白，正文仍然紧凑。
 *
 * \`pb-32\` 是给悬浮播放条留的位置（它 \`absolute\` 浮在内容上，不占布局）。
 */
export function Page({ children, narrow = false }: { children: ReactNode; /** 窄一点（1200）：首页这种「横滚区块」在大宽度下会被拉得很散。 */ narrow?: boolean }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto px-6 pt-1 pb-32 max-[1024px]:px-5 max-[640px]:px-3.5">
      <div className={narrow ? "mx-auto w-full max-w-[1200px]" : "mx-auto w-full max-w-[1440px]"}>{children}</div>
    </div>
  );
}
