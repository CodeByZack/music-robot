export interface LrcLine {
  ms: number;
  text: string;
}

/**
 * 解析 LRC。返回 null 表示没有可用的时间轴（调用方回落到纯文本歌词）。
 *
 * 兼容 [mm:ss]、[mm:ss.xx]、[m:ss.xxx]；先按 \\r?\\n 切，顺手吃掉 BOM。
 */
export function parseLrc(raw: string | null | undefined): LrcLine[] | null {
  if (!raw) return null;
  const lines: LrcLine[] = [];
  for (const line of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = /^\s*\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/.exec(line);
    if (!match) continue;
    const text = (match[3] ?? '').trim();
    if (!text) continue;
    lines.push({ ms: Number(match[1]) * 60000 + Math.round(Number(match[2]) * 1000), text });
  }
  return lines.length ? lines.sort((a, b) => a.ms - b.ms) : null;
}

/** 当前播放位置对应的歌词下标；没有时间轴 / 还没到第一行返回 -1。 */
export function activeLrcIndex(lines: LrcLine[] | null, positionMs: number): number {
  if (!lines || lines.length === 0) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].ms <= positionMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

export function plainLyrics(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\[\d+:\d+(?:\.\d+)?\]\s*/, '').trim())
    .filter(Boolean);
}
