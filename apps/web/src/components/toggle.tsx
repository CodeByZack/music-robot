/**
 * 开关（`role="switch"`）。
 *
 * 设置页里有四处一模一样的开关（插件行、写入文件、扫描后自动刮削、只看我的），
 * 每处都抄了一遍 12 行 `<button><span/></button>` 与那串魔法数字。抽出来之后
 * **尺寸只在这里定**：40 × 23，滑块 17，内缩 3 —— 改一次四处一起变。
 *
 * `label` 是给读屏和 e2e 用的名字（`aria-label`），**视觉上的标题由调用处写**：
 * 开关旁边那行说明比开关本身重要，它属于布局，不属于控件。
 */
export function Toggle({
  checked,
  onChange,
  disabled,
  label,
  title,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      disabled={disabled}
      // 整行可点时（`PanelRow onClick`）别让事件冒到行上去，否则一次点击翻两下
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={[
        'relative mt-0.5 h-[23px] w-10 shrink-0 rounded-full transition-colors disabled:opacity-40',
        checked ? 'bg-accent' : 'bg-white/16',
      ].join(' ')}
    >
      {/* 滑块颜色跟着轨道反着来：轨道白 → 滑块深色；轨道灰 → 滑块白色。
          2026-11-16：强调色改成白之后，原来「白轨道 + 白滑块」糊成一整条白胶囊，
          开 / 关完全看不出来（用户截图指出）。 */}
      <span
        className={[
          'absolute top-[3px] left-[3px] size-[17px] rounded-full transition-transform',
          checked ? 'translate-x-[17px] bg-canvas' : 'bg-ink',
        ].join(' ')}
      />
    </button>
  );
}

