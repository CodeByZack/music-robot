import { useCallback } from 'react';
import type { Song } from '@music-robot/core';
import { CollectionHeader } from '@/components/collection-header.tsx';
import { Page } from '@/components/page.tsx';
import { PlayAllBar } from '@/components/play-all.tsx';
import { DetailSkeleton } from '@/components/skeleton.tsx';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

/**
 * 收藏。做成**集合模板的第五个实例**（专辑 / 歌手 / 歌单 / 收藏共用一套头图）。
 *
 * 它不再占侧栏 —— 从歌单页顶部的「收藏」卡进来（见 playlists.tsx）。
 * 路由保持 `/favorites`：E2E（flow-02）按 heading「收藏」定位这一页。
 */
export default function FavoritesPage() {
  const load = useCallback(() => api.favorites.list(), []);
  const { data, error, loading } = useAsync<{ items: Song[]; total: number }>(load);
  const [density] = useDensity();
  const songs = data?.items ?? [];

  return (
    <Page>
      {error ? (
        <ErrorNote message={error} />
      ) : loading ? (
        <DetailSkeleton />
      ) : (
        <>
          <CollectionHeader
            kind="FAVORITES"
            title="收藏"
            meta={`${data?.total ?? 0} 首`}
            coverId={null}
            actions={<PlayAllBar songs={songs} />}
          />
          <SongTable songs={songs} density={density} />
        </>
      )}
    </Page>
  );
}
