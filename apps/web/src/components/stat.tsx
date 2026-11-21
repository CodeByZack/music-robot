/**
 * 一个统计数字。两种形态，共用同一套字号与对齐：
 *
 * * bare（默认）—— 无底卡，标签在数字下面。首页「数据统计」那一行用它，
 *   因为外面已经有一张 Panel 包着，再套一层底色会变成「卡片里的卡片」。
 * * tile —— 无底卡，用一条底部分隔线把四格分开；标签在数字上面，可选 hint。
 *   播放统计页的四格用它，和设置页的分隔线语言一致。
 *
 * 为什么抽出来：首页和统计页原来是两份私有实现（Stat / Tile），
 * 数字字号、单位色、tabular-nums 各写一遍 —— 改一处忘另一处就会「同一组数字两个大小」。
 */
export function Stat({
  label,
  value,
  unit,
  hint,
  variant = 'bare',
}: {
  label: string;
  value: string;
  /** 数字后面的单位（次 / 首 / 天）。 */
  unit?: string;
  /** 只在 tile 形态用：标签下面再补一句说明。 */
  hint?: string;
  variant?: 'bare' | 'tile';
}) {
  const number = (
    <div className="flex items-baseline gap-1">
      <b className="truncate text-2xl leading-8 font-semibold tabular-nums max-[640px]:text-xl">
        {value}
      </b>
      {unit && <span className="shrink-0 text-xs text-muted-foreground">{unit}</span>}
    </div>
  );

  if (variant === 'tile') {
    return (
      <div className="border-b border-border/70 py-4">
        <div className="text-xs text-foreground/40">{label}</div>
        <div className="mt-1.5">{number}</div>
        {hint && <div className="mt-0.5 text-xs text-foreground/40">{hint}</div>}
      </div>
    );
  }

  return (
    <div className="min-w-0">
      {number}
      <div className="mt-0.5 truncate text-xs text-foreground/40">{label}</div>
    </div>
  );
}