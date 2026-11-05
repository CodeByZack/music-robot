/**
 * 格式徽标（参考图里那枚 `FLAC` / `ALAC 24/96` / `MP3 320`）。
 *
 * 为什么做成小徽标而不是纯文字：格式是「一眼扫过去」的信息，和标题一样属于快速辨认的一层；
 * 纯文字混在灰字里读者要逐字找。徽标有个底，扫视时能直接跳过。
 *
 * 无损格式**不带码率**：FLAC 的码率随内容变（同一张专辑每首都不一样），写上去只会让人
 * 以为「码率低 = 音质差」。有损格式才写 —— 那里 320 和 128 是真差别。
 */
export function FormatBadge({
  format,
  bitrate,
}: {
  format: string | null | undefined;
  bitrate: number | null | undefined;
}) {
  if (!format) return <span className="text-ink-4">—</span>;
  const f = format.toLowerCase();
  const lossy = f === 'mp3' || f === 'aac' || f === 'm4a' || f === 'ogg';
  const name = f === 'm4a' ? 'AAC' : f.toUpperCase();
  const kbps = bitrate && bitrate > 0 ? Math.round(bitrate / 1000) : null;
  const label = lossy && kbps ? `${name} ${kbps}` : name;

  return (
    <span className="inline-flex h-[19px] shrink-0 items-center whitespace-nowrap rounded-[4px] bg-white/[.07] px-1.5 text-micro font-medium tracking-[.02em] text-ink-2 tabular-nums">
      {label}
    </span>
  );
}
