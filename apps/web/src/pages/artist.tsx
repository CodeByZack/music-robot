import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import type { AlbumSummary, Song } from '@music-robot/core';
import { CollectionHeader } from '@/components/collection-header.tsx';
import Cover from '@/components/cover.tsx';
import { Page } from '@/components/page.tsx';
import { PlayAllBar } from '@/components/play-all.tsx';
import { DetailSkeleton } from '@/components/skeleton.tsx';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

/**
 * 歌手详情。
 *
 * 页头下面是**两个 tab：专辑 / 歌曲**。以前是上下铺开（专辑网格在上面、全部歌曲
 * 在下面），专辑一多就得先滚过一整屏封面才能看见歌 —— 而这一页最常见的动作
 * 恰恰是「听他的歌」。切成 tab 之后两样都稳稳在第一屏。
 *
 * 为什么用下划线而不是药丸：药丸在深色底上要再加一层底色，整页的「块」会变多；
 * 下划线只是一条 2px 的线，安静得多（和以前曲库页那三个 tab 同一套写法，
 * 那三个删了是因为它们是侧栏的重复入口，这里不同 —— 这是同一页的两种视图）。
 */
export default function ArtistPage() {
  const { name = '' } = useParams<{ name: string }>();
  const load = useCallback(() => api.artists.get(name), [name]);
  const { data, error, loading } = useAsync<{
    artist: string;
    songs: Song[];
    albums: AlbumSummary[];
  }>(load);
  const [density] = useDensity();
  const [tab, setTab] = useState<'albums' | 'songs'>('albums');

  // 换一个歌手（同一条路由，组件不重挂）时回到第一个 tab，别把上一位的选中状态带过来
  useEffect(() => setTab('albums'), [name]);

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

  const hasAlbums = data.albums.length > 0;

  return (
    <Page>
      <CollectionHeader
        backTo="/artists"
        title={data.artist}
        meta={`${data.albums.length} 张专辑 · ${data.songs.length} 首`}
        coverId={data.albums[0]?.cover_song_id ?? null}
        titleOnCover={false}
        fallbackLabel={data.artist}
        actions={<PlayAllBar songs={data.songs} />}
      />

      {/* 一张专辑都没有的歌手：没得切，直接给歌曲列表 */}
      {hasAlbums && (
        <div
          role="tablist"
          className="mb-5 flex items-center gap-1 border-b border-line-weak"
        >
          {(
            [
              ['albums', '专辑'],
              ['songs', '歌曲'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={[
                '-mb-px px-3 py-2.5 text-nav transition-colors',
                tab === id
                  ? 'border-b-2 border-accent font-medium text-ink'
                  : 'border-b-2 border-transparent text-ink-3 hover:text-ink',
              ].join(' ')}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {tab === 'albums' && hasAlbums ? (
        <div className="grid gap-x-4 gap-y-6 [grid-template-columns:repeat(auto-fill,minmax(160px,1fr))]">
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
      ) : (
        /* 歌手列在这一页是废话（每首都是他），专辑列要留 —— 歌手页的歌来自多张专辑 */
        <SongTable songs={data.songs} density={density} showArtist={false} />
      )}
    </Page>
  );
}
