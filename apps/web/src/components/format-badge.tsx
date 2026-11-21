import { Badge } from '@/components/ui/badge.tsx';

/**
 * 格式徽标（`FLAC` / `ALAC 24/96` / `MP3 320`）。
 *
 * 为什么做成小徽标：格式是「一眼扫过去」的信息，纯文字混在灰字里要逐字找。
 * 无损格式**不带码率**（FLAC 的码率随内容变，写上去会误导）；有损才写。
 *
 * 底与字号来自 shadcn Badge，这里固定「小一号」的尺寸，别在调用处改。
 */
export function FormatBadge({
  format,
  bitrate,
}: {
  format: string | null | undefined;
  bitrate: number | null | undefined;
}) {
  if (!format) return <span className="text-foreground/40">—</span>;
  const f = format.toLowerCase();
  const lossy = f === 'mp3' || f === 'aac' || f === 'm4a' || f === 'ogg';
  const name = f === 'm4a' ? 'AAC' : f.toUpperCase();
  const kbps = bitrate && bitrate > 0 ? Math.round(bitrate / 1000) : null;
  const label = lossy && kbps ? `${name} ${kbps}` : name;

  return (
    <Badge
      variant="secondary"
      className="h-[19px] rounded-[4px] px-1.5 text-xs font-medium tracking-[.02em] text-foreground/70 tabular-nums"
    >
      {label}
    </Badge>
  );
}
