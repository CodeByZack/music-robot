import { useCallback } from 'react';
import { useParams } from 'react-router';
import type { Album, Song } from '@music-robot/core';
import { CollectionHeader } from '@/components/collection-header.tsx';
import { FormatBadge } from '@/components/format-badge.tsx';
import { Page } from '@/components/page.tsx';
import { DetailSkeleton } from '@/components/skeleton.tsx';
import { PlayAllBar } from '@/components/play-all.tsx';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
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
            {genre && <span className="text-foreground/40">·</span>}
            {genre && <span>{genre}</span>}
            <span className="text-foreground/40">·</span>
            <span>{songs.length} 首</span>
            {totalDuration(songs) && <span className="text-foreground/40">·</span>}
            {totalDuration(songs) && <span className="tabular-nums">{totalDuration(songs)}</span>}
            {firstFormat && <FormatBadge format={firstFormat.format} bitrate={firstFormat.bitrate_bps} />}
          </>
        }
        actions={<PlayAllBar songs={songs} />}
      />

      <SongTable songs={songs} density={density} showCover={false} showAlbum={false} showArtist={false} />
    </Page>
  );
}
