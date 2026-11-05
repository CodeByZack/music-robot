import type { ReactNode } from 'react';

/**
 * 设置类页面的两个积木：`Panel`（一节）+ `PanelRow`（节里的一行）。
 *
 * ## 2026-11-05 改成「平铺」而不是「卡片」
 *
 * 参考的样式是：**没有卡片底色**，一节就是一个标题 + 若干行，行与行之间一条极淡的
 * 分隔线，节与节之间空出明显的一段。以前每节是一个 `bg-white/[.04]` 的圆角块，
 * 一页里叠三四个盒子，边界和「行」争注意力 —— 而且和页面底色只差 4%，看着反而脏。
 *
 * 行的版式：**左标题（+说明），右控件，控件右对齐**。说明放在标题下面一行小字，
 * 不放在右侧列 —— 右侧列留给控件，宽度才稳定。
 */
export function Panel({
  title,
  hint,
  actions,
  children,
}: {
  title: string;
  /** 节标题下面的一句说明（可选）。 */
  hint?: ReactNode;
  /** 标题行右侧（计数、主操作按钮）。 */
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mb-9 last:mb-0">
      <div className="mb-2.5 flex items-baseline gap-3">
        <h2 className="text-section font-semibold text-ink">{title}</h2>
        <span className="flex-1" />
        {actions}
      </div>
      {hint && <p className="mb-3 text-nav leading-6 text-ink-4">{hint}</p>}
      <div className="border-t border-line-weak">{children}</div>
    </section>
  );
}

/**
 * 一行设置：左标题（+ 说明），右控件。
 *
 * 控件**右对齐且宽度稳定**（调用处给固定宽度，比如 `w-[360px]`）——
 * 参考图里那几个下拉框就是同一个宽度、同一条右边界，扫一眼就能比较。
 */
export function PanelRow({
  label,
  hint,
  children,
}: {
  label: ReactNode;
  /** 标题下面那行小字。**说明比标题重要**：写清这一项的后果，别只重复标题。 */
  hint?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-line-weak py-4 last:border-b-0">
      <div className="min-w-0 flex-1">
        <span className="block text-lead text-ink">{label}</span>
        {hint && <span className="mt-0.5 block text-nav leading-6 text-ink-4">{hint}</span>}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2">{children}</div>
    </div>
  );
}
