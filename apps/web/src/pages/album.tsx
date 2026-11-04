import { useCallback } from 'react';
import { useParams } from 'react-router';
import type { Album, Song } from '@music-robot/core';
import { CollectionHeader } from '@/components/collection-header.tsx';
import { Page } from '@/components/page.tsx';
import { PlayAllBar } from '@/components/play-all.tsx';
import { DetailSkeleton } from '@/components/skeleton.tsx';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

/** 毫秒 → 「44 分钟」。专辑总时长用整分钟就够，不需要秒。 */
function totalMinutes(songs: Song[]): string {
  const ms = songs.reduce((sum, s) => sum + (s.duration_ms ?? 0), 0);
  const min = Math.round(ms / 60000);
  return min > 0 ? `${min} 分钟` : '';
}

/** 专辑详情（集合模板 D）。 */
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

  const meta = [album.album_artist, album.year ? String(album.year) : null, `${songs.length} 首`, totalMinutes(songs)]
    .filter(Boolean)
    .join(' · ');

  return (
    <Page>
      <CollectionHeader
        kind="ALBUM"
        title={album.name}
        meta={meta}
        coverId={songs[0]?.id ?? null}
        fallbackLabel={album.name}
        actions={<PlayAllBar songs={songs} />}
      />
      <SongTable songs={songs} density={density} showIndex />
    </Page>
  );
}
