import type { LyricLine } from '@/lib/lyrics-types.ts';

/**
 * 歌词解析（播放页 + 底部播放条共用一份）。
 *
 * ## 为什么要有两种时间轴
 *
 * 后端的判定宽得多（见 src/service/scrape.rs 的 is_timestamp_tag）：
 *   · `[00:12]` / `[00:12.34]`   —— 标准 LRC（分:秒）
 *   · `[0:00:12]` / `[0:00:12.34]` —— 时:分:秒，QQ 音乐 QRC 转出来的常见这种
 *
 * 前端以前只认第一种，于是 `[0:00:41]你曾记得` 这种整行匹配不上、退回「纯文本」显示，
 * 方括号原样露在页面上，高亮也只是按进度等比猜（2026-12-13 用户截图）。
 * **两边的口径必须一致**，否则库里明明是同步歌词，播放器却当没时间轴。
 */

/** 一行开头的时间轴：`[mm:ss]` / `[mm:ss.xx]` / `[h:mm:ss]` / `[h:mm:ss.xxx]`。 */
const STAMP = /^\[(\d{1,3}):(\d{1,2})(?::(\d{1,2}))?(?:\.(\d{1,3}))?\]/;

/** 匹配结果 → 毫秒。2 段式是 `分:秒`，3 段式是 `时:分:秒`。 */
function stampMs(m: RegExpExecArray): number {
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = m[3] === undefined ? null : Number(m[3]);
  const frac = m[4] === undefined ? 0 : Number((m[4] + '00').slice(0, 3));
  const minutes = c === null ? a : a * 60 + b;
  const seconds = c === null ? b : c;
  return minutes * 60_000 + seconds * 1000 + frac;
}

/**
 * 这一行开头的 `[...]` 是不是**元数据**标签（`[ar:周杰伦]` `[id:$00000000]` `[total:214]`）。
 *
 * 判法和后端 strip_lrc_timestamps 一致：冒号前全是字母数字下划线才算，
 * 所以 `[副歌]` 这种正文里的方括号不会被误伤。
 */
function isMetadataTag(tag: string): boolean {
  const i = tag.indexOf(':');
  if (i <= 0) return false;
  const key = tag.slice(0, i);
  return /^[A-Za-z0-9_]+$/.test(key);
}

/** 把行首连续的 `[..]` 全吃掉，返回剩下的正文。 */
function stripLeadingTags(line: string): string {
  let rest = line.trimStart();
  for (;;) {
    if (!rest.startsWith('[')) break;
    const close = rest.indexOf(']');
    if (close < 0) break;
    const tag = rest.slice(1, close);
    if (!isMetadataTag(tag) && !STAMP.test(rest)) break;
    rest = rest.slice(close + 1);
  }
  return rest.trim();
}

/**
 * LRC → 带时间轴的行。**只返回有时间戳的行**（没有时间轴的文件请用 plainLyricLines）。
 *
 * 一行挂多个时间戳（`[00:12.00][01:20.00]副歌`）是合法写法，会展开成多条。
 */
export function parseLrc(raw: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const source of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    let rest = source.trimStart();
    const stamps: number[] = [];
    for (;;) {
      const m = STAMP.exec(rest);
      if (!m) break;
      stamps.push(stampMs(m));
      rest = rest.slice(m[0].length);
    }
    const text = stripLeadingTags(rest);
    if (stamps.length === 0 || !text) continue;
    for (const ms of stamps) out.push({ ms, text });
  }
  return out;
}

/**
 * 没有时间轴的歌词 → 纯文本行（顺手洗掉 `[ar:…]` 这类元数据，别当歌词显示）。
 */
export function plainLyricLines(raw: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const source of raw.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const text = stripLeadingTags(source);
    if (!text) continue;
    out.push({ ms: -1, text });
  }
  return out;
}
