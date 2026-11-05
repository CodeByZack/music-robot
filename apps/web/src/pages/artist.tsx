import { useCallback } from 'react';
import { Link, useParams } from 'react-router';
import type { AlbumSummary, Song } from '@music-robot/core';
import { CollectionHeader } from '@/components/collection-header.tsx';
import Cover from '@/components/cover.tsx';
import { Page } from '@/components/page.tsx';
import { PlayAllBar } from '@/components/play-all.tsx';
import { DetailSkeleton } from '@/components/skeleton.tsx';
import { SectionHeader } from '@/components/page-header.tsx';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

/** 歌手详情（集合模板 D + 专辑小网格）。 */
export default function ArtistPage() {
  const { name = '' } = useParams<{ name: string }>();
  const load = useCallback(() => api.artists.get(name), [name]);
  const { data, error, loading } = useAsync<{
    artist: string;
    songs: Song[];
    albums: AlbumSummary[];
  }>(load);
  const [density] = useDensity();

  if (error) {
    return (
      <Page>
        <ErrorNote message={error} />
      </Page>
    );
  }
  if (loading || !data) {
    return (
      <Page>
        <DetailSkeleton />
      </Page>
    );
  }

  return (
    <Page>
      <CollectionHeader
        title={data.artist}
        meta={`${data.albums.length} 张专辑 · ${data.songs.length} 首`}
        coverId={data.albums[0]?.cover_song_id ?? null}
        titleOnCover={false}
        fallbackLabel={data.artist}
        actions={<PlayAllBar songs={data.songs} />}
      />

      {data.albums.length > 0 && (
        <section className="mb-8">
          <SectionHeader title="专辑" />
          <div className="grid gap-x-4 gap-y-6 [grid-template-columns:repeat(auto-fill,minmax(140px,1fr))]">
            {data.albums.map((a) => (
              <Link key={a.id} to={`/albums/${a.id}`} className="group min-w-0">
                <Cover
                  id={a.cover_song_id ?? a.id * 31}
                  className="aspect-square w-full"
                  rounded="rounded-lg"
                  glyphClass="text-2xl"
                  label={a.name}
                />
                <div className="mt-2 overflow-hidden text-nav font-medium text-ellipsis whitespace-nowrap group-hover:text-ink">
                  {a.name}
                </div>
                <div className="text-xs leading-5 text-ink-3">{a.song_count} 首</div>
              </Link>
            ))}
          </div>
        </section>
      )}

      <SectionHeader title="全部歌曲" />
      {/* 歌手列在这一页是废话（每首都是他），专辑列要留 —— 歌手页的歌来自多张专辑 */}
      <SongTable songs={data.songs} density={density} showArtist={false} />
    </Page>
  );
}
