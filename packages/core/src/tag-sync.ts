import type { Song, SongTagValues, TagFieldPatch } from './types.ts';

/**
 * 「数据库里是空、文件里还有」的字段 → 写文件时清空（传 null）。
 *
 * 为什么需要：删除流派这类操作只改数据库；如果同步时跳过空字段，文件里的流派
 * 永远删不掉（用户 2026-11-15 实测：编辑页删掉流派后同步，文件里还在）。
 *
 * 只处理**数据库真有列**的字段。作曲 / 注释 / 音轨总数 / 碟号总数只存在于文件里，
 * 数据库压根没有它们的值，不能因为「空」就把人家的作曲删了。
 *
 * 标题不在此列：数据库标题为空通常是数据坏了，不是用户想删标题。
 */
export function clearedFields(db: Song, file: SongTagValues): TagFieldPatch {
  const out: TagFieldPatch = {};
  const empty = (v: string | null | undefined) => !v || !v.trim();

  if (empty(db.album) && file.album) out.album = null;
  if (empty(db.artists) && file.artists.length > 0) out.artists = null;
  if (empty(db.album_artist) && file.album_artist) out.album_artist = null;
  if (db.year == null && file.year) out.year = null;
  if (empty(db.genres) && file.genres.length > 0) out.genres = null;
  if (db.track == null && file.track != null) out.track = null;
  if (db.disc == null && file.disc != null) out.disc = null;
  if (empty(db.lyrics) && file.lyrics) out.lyrics = null;
  if (empty(db.timed_lyrics) && file.lyrics_timed) out.lyrics_timed = null;
  return out;
}