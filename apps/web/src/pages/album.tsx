import { useCallback } from 'react';
import { useParams } from 'react-router';
import type { Album, Song } from '@music-robot/core';
import { CollectionHeader } from '@/components/collection-header.tsx';
import { FormatBadge } from '@/components/format-badge.tsx';
import { Page } from '@/components/page.tsx';
import { DetailSkeleton } from '@/components/skeleton.tsx';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
import { usePlayer } from '@/lib/player.tsx';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

/** 毫秒 → 「41:32」。整张专辑的长度用 分:秒，比「44 分钟」更有核对感。 */
function totalDuration(songs: Song[]): string {
  const ms = songs.reduce((sum, s) => sum + (s.duration_ms ?? 0), 0);
  if (ms <= 0) return '';
  const t = Math.round(ms / 1000);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

/**
 * 专辑详情。版式照参考图：
 *
 * 左侧 240px 封面（标题压在封面下沿），右侧「专辑 / 大标题 / 歌手 / 元信息一行 / 操作行」，
 * 下面是**不带封面、不带专辑列**的曲目表（标题 / 时长 / ♡）。
 */
export default function AlbumPage() {
  const { id } = useParams<{ id: string }>();
  const aid = Number(id);
  const load = useCallback(() => api.albums.get(aid), [aid]);
  const { data, error, loading } = useAsync<{ album: Album; songs: Song[] }>(load);
  const [density] = useDensity();
  const player = usePlayer();
  const songs = data?.songs ?? [];
  const album = data?.album;

  if (error) {
    return (
      <Page>
        <ErrorNote message={error} />
      </Page>
    );
  }
  if (loading || !album) {
    return (
      <Page>
        <DetailSkeleton />
      </Page>
    );
  }

  // 流派取第一首的（同一张专辑基本一致；后端没有专辑级流派字段）
  const genre = songs[0]?.genres?.split(' / ')[0]?.trim();
  const firstFormat = songs[0];

  function shuffle() {
    const list = [...songs];
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = list[i];
      list[i] = list[j] as Song;
      list[j] = tmp as Song;
    }
    player.playList(list, 0);
  }

  return (
    <Page>
      <CollectionHeader
        backTo="/albums"
        title={album.name}
        subtitle={album.album_artist ?? undefined}
        coverId={songs[0]?.id ?? null}
        fallbackLabel={album.name}
        meta={
          <>
            {album.year && <span>{album.year}</span>}
            {genre && <span className="text-ink-4">·</span>}
            {genre && <span>{genre}</span>}
            <span className="text-ink-4">·</span>
            <span>{songs.length} 首</span>
            {totalDuration(songs) && <span className="text-ink-4">·</span>}
            {totalDuration(songs) && <span className="tabular-nums">{totalDuration(songs)}</span>}
            {firstFormat && <FormatBadge format={firstFormat.format} bitrate={firstFormat.bitrate_bps} />}
          </>
        }
        actions={
          <>
            <button
              type="button"
              onClick={() => player.playList(songs, 0)}
              disabled={songs.length === 0}
              className="flex h-9 items-center gap-2 rounded-full bg-accent-strong px-4 text-nav font-medium text-canvas transition-colors hover:bg-accent-hover disabled:opacity-40"
            >
              <svg className="ico-sm" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                <path d="M5 3.5v9L13 8z" />
              </svg>
              播放
            </button>
            <button
              type="button"
              onClick={shuffle}
              disabled={songs.length === 0}
              className="flex h-9 items-center gap-2 rounded-full bg-surface px-4 text-nav text-ink-2 transition-colors hover:bg-surface-hover disabled:opacity-40"
            >
              <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M2 5h2.5l7 6H14" />
                <path d="M2 11h2.5l7-6H14" />
                <path d="M12 3.2 14 5l-2 1.8" />
                <path d="M12 9.2 14 11l-2 1.8" />
              </svg>
              随机播放
            </button>
          </>
        }
      />

      <SongTable songs={songs} density={density} showCover={false} showAlbum={false} showArtist={false} />
    </Page>
  );
}
