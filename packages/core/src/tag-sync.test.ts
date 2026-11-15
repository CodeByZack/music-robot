import test from 'node:test';
import assert from 'node:assert/strict';

import { clearedFields } from './tag-sync.ts';
import type { Song, SongTagValues } from './types.ts';

function song(patch: Partial<Song>): Song {
  return {
    id: 1, album_id: null, title: '七里香', artists: '周杰伦', album_artist: null,
    year: null, genres: null, track: null, disc: null, duration_ms: null,
    bitrate_bps: null, format: 'mp3', file_size: null, scrape_status: 'done',
    ...patch,
  } as Song;
}

function file(patch: Partial<SongTagValues>): SongTagValues {
  return {
    title: '七里香', artists: ['周杰伦'], album: null, album_artist: null,
    track: null, track_total: null, disc: null, disc_total: null, year: null,
    genres: [], composers: [], comment: null, lyrics: null, lyrics_timed: null,
    ...patch,
  };
}

test('数据库删掉的流派会从文件里清掉', () => {
  const out = clearedFields(song({ genres: null }), file({ genres: ['Pop'] }));
  assert.deepEqual(out, { genres: null });
});

test('数据库还有值的字段不动', () => {
  const out = clearedFields(song({ genres: 'Pop' }), file({ genres: ['Pop'] }));
  assert.deepEqual(out, {});
});

test('只存在于文件的作曲/注释不会被误删', () => {
  const out = clearedFields(
    song({ genres: null }),
    file({ genres: [], composers: ['某人'], comment: 'rip by x' }),
  );
  assert.deepEqual(out, {});
});

test('标题为空也不清空文件标题', () => {
  const out = clearedFields(song({ title: null }), file({ title: '七里香' }));
  assert.deepEqual(out, {});
});