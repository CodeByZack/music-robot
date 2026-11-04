/**
 * 歌曲信息编辑页的**表单原子**与字段转换。
 *
 * 两个方向各一个函数，别混用：
 *   * [`dbPatchOf`] —— 表单 → 数据库（`PATCH /api/songs/{id}`）
 *   * [`fileFieldsOf`] —— 数据库里的歌 → 文件标签（`PATCH /api/songs/{id}/tags`）
 *
 * 为什么单独一个文件：主页面要同时管「编辑字段」「刮削」「同步到文件」三件事，
 * 全塞一处已经过千行。这里的东西与业务无关（谁都能用），搬出来两边都清爽。
 */
import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react';
import type { Song, SongMetaPatch, TagFieldPatch } from '@music-robot/core';

/**
 * 表单形态：全部用字符串表示，提交时再转成后端的类型。
 *
 * 字段就是 `songs` 表**真有的那些** —— 数据库是这一页的真相，
 * 文件里才有的作曲 / 注释 / 音轨总数 / 碟号总数不在其中（见页面上的「仅文件」一栏）。
 *
 * `artists` / `genres` 是**一整串**（库里就是这么存，多个用 ` / ` 分隔），
 * 不做多值控件：拆开再拼回去会把「Earth, Wind & Fire」这种名字拆坏。
 */
export interface Form {
  title: string;
  artists: string;
  album: string;
  album_artist: string;
  year: string;
  track: string;
  disc: string;
  genres: string;
  lyrics: string;
  timed_lyrics: string;
}

/**
 * 刮削提议的字段 ↔ 表单字段。
 *
 * 为什么要一张表：插件协议用**单数**（`artist` / `genre`），而表单与 PATCH 用
 * **复数**（`artists` / `genres`）。一一对应写在一处，免得散在渲染与填充两个地方。
 */
export const SCRAPE_FIELDS: { key: string; formKey: keyof Form; label: string }[] = [
  { key: 'title', formKey: 'title', label: '标题' },
  { key: 'artist', formKey: 'artists', label: '歌手' },
  { key: 'album', formKey: 'album', label: '专辑' },
  { key: 'year', formKey: 'year', label: '年份' },
  { key: 'genre', formKey: 'genres', label: '流派' },
  { key: 'track', formKey: 'track', label: '音轨' },
];

/**
 * 库里的多值串 → 文件层的数组。分隔符**只有** ` / `（带空格）。
 *
 * 为什么不用逗号：`artists` 在库里是扫描时 `join(" / ")` 写进去的，
 * 一列字符串。用逗号拆会把「Earth, Wind & Fire」拆成两个歌手。
 */
export function splitSlash(raw: string): string[] {
  return raw
    .split(' / ')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 空串 ↔ null：界面里「清空输入框」就是「清掉这个字段」。 */
export function textOrNull(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

/** 数字输入：空 = 清空，非数字 = 报错（不静默当成 0）。 */
export function numOrNull(raw: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < 0) return { ok: false };
  return { ok: true, value: n };
}

/** 提议值 → 表单字符串。`null`（插件要求清空）落到空串，提交时会被翻成 `null`。 */
export function propText(value: string | number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

/** 库里的歌 → 表单初值。数字列统一转成字符串（输入框只认字符串）。 */
export function formFromSong(song: Song): Form {
  return {
    title: song.title ?? '',
    artists: song.artists ?? '',
    album: song.album ?? '',
    album_artist: song.album_artist ?? '',
    year: song.year == null ? '' : String(song.year),
    track: song.track == null ? '' : String(song.track),
    disc: song.disc == null ? '' : String(song.disc),
    genres: song.genres ?? '',
    lyrics: song.lyrics ?? '',
    timed_lyrics: song.timed_lyrics ?? '',
  };
}

/**
 * 表单 → `PATCH /api/songs/{id}` 的字段（**数据库**）。
 *
 * **只输出与初值不同的项**：没变的省略（后端保持原样）、清空的传 `null`、改过的传新值。
 * 全量提交虽然也对，但会把用户没碰的列也重写一遍 —— 没必要，也更容易出错。
 */
export function dbPatchOf(form: Form, initial: Form): { fields: SongMetaPatch; invalid: string[] } {
  const fields: SongMetaPatch = {};
  const invalid: string[] = [];

  const text = (key: 'title' | 'artists' | 'album' | 'album_artist' | 'genres' | 'lyrics' | 'timed_lyrics') => {
    if (form[key] === initial[key]) return;
    fields[key] = textOrNull(form[key]);
  };
  const number = (key: 'year' | 'track' | 'disc', label: string) => {
    if (form[key] === initial[key]) return;
    const parsed = numOrNull(form[key]);
    if (!parsed.ok) {
      invalid.push(label);
      return;
    }
    fields[key] = parsed.value;
  };

  text('title');
  text('artists');
  text('album');
  text('album_artist');
  text('genres');
  text('lyrics');
  text('timed_lyrics');
  number('year', '年份');
  number('track', '音轨');
  number('disc', '碟号');

  return { fields, invalid };
}

/**
 * 库里的歌 → `PATCH /api/songs/{id}/tags` 的字段（**文件**）。
 *
 * 三条规矩：
 * 1. **只给有值的字段** —— 不传 = 不改。数据库里是空的字段，不去清空文件里已有的内容
 *    （「同步」是补写，不是镜像；要清空请去文件那一层手动改）。
 * 2. `artists` / `genres` 从「` / ` 串」拆回数组（文件层收数组）。
 * 3. `year` 在文件层是字符串。
 */
export function fileFieldsOf(song: Song): TagFieldPatch {
  const fields: TagFieldPatch = {};
  const text = (value: string | null | undefined) => {
    const t = value?.trim();
    return t ? t : null;
  };

  const title = text(song.title);
  if (title) fields.title = title;
  const album = text(song.album);
  if (album) fields.album = album;
  const albumArtist = text(song.album_artist);
  if (albumArtist) fields.album_artist = albumArtist;
  const lyrics = text(song.lyrics);
  if (lyrics) fields.lyrics = lyrics;
  const timed = text(song.timed_lyrics);
  if (timed) fields.lyrics_timed = timed;
  const artists = song.artists ? splitSlash(song.artists) : [];
  if (artists.length > 0) fields.artists = artists;
  const genres = song.genres ? splitSlash(song.genres) : [];
  if (genres.length > 0) fields.genres = genres;
  if (song.year != null) fields.year = String(song.year);
  if (song.track != null) fields.track = song.track;
  if (song.disc != null) fields.disc = song.disc;
  return fields;
}

/**
 * 输入框底色用 `black/25` 而**不是** `surface`：
 * 面板本身就是 8% 白，输入框再用 8% 白的话两者边界完全看不出来（第一版就是这样，整片糊在一起）。
 *
 * ⚠️ 这里**不含宽度**：宽度由调用处给（`w-full` 或固定宽）。
 * 放进来的话会和局部的 `w-[78px]` 撞车 —— 谁生效取决于 Tailwind 产物里的先后顺序，
 * 实测是 `w-full` 赢，于是「音轨 / 总数」两个框被拉成了满宽（已踩）。
 */
export const INPUT =
  'rounded-md bg-black/25 px-3 py-[7px] text-nav text-ink outline-none transition-colors placeholder:text-ink-4 focus:bg-black/40';

/**
 * 一行「标签 + 输入」。
 *
 * 提示（「多个用 / 分隔」这种）放在**输入框下面**而不是右侧一个独立列 ——
 * 右侧列在窄一点的时候会被压成竖排，很难看。
 *
 * ## 为什么冒号左边是 <span> 但输入框仍然有名字
 *
 * 以前左边只有一句 `<span>标题</span>`，和 input 之间**没有任何关联** ——
 * 读屏软件读不出这个框叫什么（「编辑框，空白」），E2E 也没法 `getByLabel` 定位
 * （2026-10-23 写流程 3 时撞到）。
 *
 * 现在给标签一个 `useId()`，再用 `aria-labelledby` 指到它：
 * 视觉上仍然是「左边一列文字」，语义上却是**真正的字段名**。
 * 用 `aria-labelledby` 而不是 `<label htmlFor>` 是因为 children 是任意节点，
 * 拿不到它的 id；`cloneElement` 注入对 input/textarea 都生效。
 *
 * ⚠️ 只对单个可输入元素有效：children 若是几个输入并排的容器，
 * `cloneElement` 会把 aria 属性挂到那个容器上，等于没有标签。
 */
export function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const labelId = useId();
  const labelled = isValidElement(children)
    ? cloneElement(children as ReactElement<{ 'aria-labelledby'?: string }>, {
        'aria-labelledby': labelId,
      })
    : children;
  return (
    <div className="grid grid-cols-[84px_minmax(0,1fr)] items-center gap-x-4">
      <span id={labelId} className="text-nav text-ink-3">
        {label}
      </span>
      <div className="min-w-0 py-1">{labelled}</div>
      {hint ? (
        <>
          <span />
          <span className="pb-1 text-micro text-ink-4">{hint}</span>
        </>
      ) : null}
    </div>
  );
}


/**
 * 长文本字段用的输入框（歌手 / 流派）。
 *
 * 用**自适应高度的 textarea** 而不是单行 input：真实曲库里这两个字段经常被塞进
 * 脏数据 —— 实测有一首的「作曲」就是整段带时间轴的 LRC（一千多字）。
 * 单行 input 里那串东西只能横向卷，根本读不出来；textarea 会自动长高，
 * 一眼就能看出「这个标签是脏的」，也好整段重填。
 *
 * `field-sizing-content` 是 Tailwind v4 / Chromium 的自适应内容高度；
 * 老浏览器不支持时会退化成 `rows={1}` 的固定一行高 —— 依然可用。
 */
export function ListInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <textarea
      rows={1}
      className={`${INPUT} field-sizing-content max-h-[132px] w-full resize-none leading-5`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
    />
  );
}

/** 分组卡片。 */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl bg-surface p-4">
      <h3 className="mb-3 text-micro tracking-[.24em] text-ink-4 uppercase">{title}</h3>
      {children}
    </section>
  );
}

/**
 * 一行「标签 : 值」。
 *
 * 刻意**左对齐 + 定宽标签**，而不用 `justify-between` 左右分开：
 * 这个列表会出现在宽度差很大的两种容器里（宽屏 210px 的封面栏、窄屏一半屏宽的
 * 右侧栏），分开对齐时标签和值会被拉得老远，看着散。定宽标签在两种宽度下都紧凑。
 */
export function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="w-[52px] shrink-0 text-ink-4">{label}</dt>
      <dd className="min-w-0 flex-1 truncate text-ink-3">{value}</dd>
    </div>
  );
}
