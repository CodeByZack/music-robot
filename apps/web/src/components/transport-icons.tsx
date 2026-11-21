/**
 * 播放器传输键的图标：**唯一一组不用 lucide 的图标**。
 *
 * 为什么不用 lucide 的 `SkipBack` / `Play` / `Pause`：
 * 它是「描边 + 填充」两个都画的 —— 打开 `fill-current` 之后，三角形会多出一圈
 * 描边、在 20px 下看起来是「空心的粗边三角」，和站里其它纯描边图标不搭
 * （用户 2026-11-21：「这 icon 能换成以前那种形式的嘛，现在和其它 icon 不配」）。
 *
 * 所以保留 16 格手绘几何：**纯填充、无描边**，和改版前（2026-11 之前）一模一样。
 * 调用处只传尺寸，颜色跟着 `currentColor` 走，不要再加 `fill-current`。
 * 新增传输类图标（比如快进 15 秒）也放这个文件，别散在页面里。
 */
type Props = { className?: string };

/** ▶ 实心三角（播放 / 「播放全部」/ 扫描按钮共用）。 */
export function PlayGlyph({ className }: Props) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path d="M5 3.5v9L13 8z" />
    </svg>
  );
}

/** ⏸ 两根实心竖条。 */
export function PauseGlyph({ className }: Props) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path d="M5 3.5h2.4v9H5zM8.6 3.5H11v9H8.6z" />
    </svg>
  );
}

/** ⏮ 实心三角 + 实心竖条（上一首）。 */
export function PrevGlyph({ className }: Props) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path d="M12.5 4v8l-6-4z" />
      <path d="M3.5 4h1.2v8H3.5z" />
    </svg>
  );
}

/** ⏭ 实心三角 + 实心竖条（下一首）。 */
export function NextGlyph({ className }: Props) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path d="M3.5 4v8l6-4z" />
      <path d="M11.3 4h1.2v8h-1.2z" />
    </svg>
  );
}
