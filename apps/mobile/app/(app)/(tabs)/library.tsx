import { useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Disc3, Heart, ListMusic } from 'lucide-react-native';
import type { Song } from '@music-robot/core';
import { Segmented } from '@/components/Segmented';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SongRow } from '@/components/SongRow';
import { AlbumCard } from '@/components/Cards';
import { ArtistRow } from '@/components/RowItems';
import { Skeleton, EmptyState, ErrorState } from '@/components/States';
import { ActionSheet } from '@/components/ActionSheet';
import { AddToPlaylistSheet } from '@/components/AddToPlaylistSheet';
import { useApi } from '@/lib/session';
import { usePlayer } from '@/lib/player';
import { usePaged } from '@/lib/queries';
import { useToast } from '@/components/Toast';
import { albumHref, artistHref } from '@/lib/nav';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { formatCount } from '@/lib/format';

type Tab = 'songs' | 'albums' | 'artists';
type Sort = '-added_at' | 'title';

export default function LibraryScreen() {
  const api = useApi();
  const router = useRouter();
  const player = usePlayer();
  const toast = useToast();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<Tab>(
    params.tab === 'albums' ? 'albums' : params.tab === 'artists' ? 'artists' : 'songs',
  );
  const [sort, setSort] = useState<Sort>('-added_at');
  const [selected, setSelected] = useState<Song | null>(null);
  const [addSong, setAddSong] = useState<Song | null>(null);

  const songs = usePaged('lib-songs:' + sort, (page) =>
    api.library.list({ page, page_size: 100, sort }).then((res) => ({ items: res.items, total: res.total })),
  );
  const albums = usePaged('lib-albums', (page) =>
    api.albums.list({ page, page_size: 50 }).then((res) => ({ items: res.items, total: res.total })),
  );
  const artists = usePaged('lib-artists', (page) =>
    api.artists.list({ page, page_size: 50 }).then((res) => ({ items: res.items, total: res.total })),
  );


  function playSong(song: Song) {
    const list = songs.items;
    player.playList(list.length ? list : [song], song.id);
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader
        title="音乐库"
        subtitle={
          tab === 'songs'
            ? '共 ' + formatCount(songs.total || songs.items.length) + ' 首歌曲'
            : tab === 'albums'
              ? '共 ' + formatCount(albums.total) + ' 张专辑'
              : '共 ' + formatCount(artists.total) + ' 位歌手'
        }
      />
      <View style={styles.segmentWrap}>
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'songs', label: '歌曲' },
            { value: 'albums', label: '专辑' },
            { value: 'artists', label: '歌手' },
          ]}
        />
      </View>

      {tab === 'songs' ? (
        <FlatList
          data={songs.items}
          keyExtractor={(item) => String(item.id)}
          renderItem={({ item }) => (
            <SongRow
              song={item}
              active={player.current?.id === item.id}
              onPress={() => playSong(item)}
              onMore={() => setSelected(item)}
            />
          )}
          ListHeaderComponent={
            <View style={styles.tools}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setSort((prev) => (prev === '-added_at' ? 'title' : '-added_at'))}
              >
                <Text style={styles.sort}>{sort === '-added_at' ? '最近添加' : '标题'} ▾</Text>
              </Pressable>
              <Text style={styles.count}>{songs.total} 首</Text>
            </View>
          }
          ListEmptyComponent={
            songs.loading ? (
              <Skeleton />
            ) : songs.error ? (
              <ErrorState message={songs.error} onRetry={songs.reload} />
            ) : (
              <EmptyState title="曲库还是空的" hint="去电脑上添加库根并扫描一次。" />
            )
          }
          onEndReached={songs.loadMore}
          onEndReachedThreshold={0.4}
          refreshControl={<RefreshControl refreshing={false} onRefresh={songs.reload} tintColor={colors.muted} />}
          contentContainerStyle={styles.list}
        />
      ) : null}

      {tab === 'albums' ? (
        <FlatList
          data={albums.items}
          keyExtractor={(item) => String(item.id)}
          numColumns={2}
          columnWrapperStyle={styles.albumRow}
          renderItem={({ item }) => (
            <AlbumCard album={item} width={173} onPress={() => router.push(albumHref(item.id))} />
          )}
          ListEmptyComponent={
            albums.loading ? (
              <Skeleton />
            ) : albums.error ? (
              <ErrorState message={albums.error} onRetry={albums.reload} />
            ) : (
              <EmptyState title="还没有专辑" hint="扫描曲库后，专辑会出现在这里。" />
            )
          }
          onEndReached={albums.loadMore}
          onEndReachedThreshold={0.4}
          contentContainerStyle={styles.albumList}
        />
      ) : null}

      {tab === 'artists' ? (
        <FlatList
          data={artists.items}
          keyExtractor={(item) => item.name}
          renderItem={({ item }) => (
            <ArtistRow artist={item} onPress={() => router.push(artistHref(item.name))} />
          )}
          ListEmptyComponent={
            artists.loading ? (
              <Skeleton />
            ) : artists.error ? (
              <ErrorState message={artists.error} onRetry={artists.reload} />
            ) : (
              <EmptyState title="还没有歌手" hint="扫描曲库后，歌手会出现在这里。" />
            )
          }
          onEndReached={artists.loadMore}
          onEndReachedThreshold={0.4}
          contentContainerStyle={styles.list}
        />
      ) : null}

      <ActionSheet
        visible={!!selected}
        title={selected?.title ?? undefined}
        subtitle={selected ? (selected.artists ?? '') + ' · ' + (selected.album ?? '') : undefined}
        onClose={() => setSelected(null)}
        items={
          selected
            ? [
                {
                  label: '下一首播放',
                  icon: <ListMusic size={20} color={colors.muted} strokeWidth={1.8} />,
                  onPress: () => {
                    player.playNext(selected);
                    toast('已插到下一首');
                  },
                },
                {
                  label: '收藏',
                  icon: <Heart size={20} color={colors.muted} strokeWidth={1.8} />,
                  onPress: () => {
                    void api.favorites.add(selected.id).then(() => toast('已收藏')).catch(() => toast('没收藏上，稍后再试'));
                  },
                },
                {
                  label: '添加到歌单',
                  icon: <ListMusic size={20} color={colors.muted} strokeWidth={1.8} />,
                  onPress: () => setAddSong(selected),
                },
                ...(selected.album_id
                  ? [
                      {
                        label: '查看专辑',
                        icon: <Disc3 size={20} color={colors.muted} strokeWidth={1.8} />,
                        onPress: () => router.push(albumHref(selected.album_id as number)),
                      },
                    ]
                  : []),
              ]
            : []
        }
      />
      {addSong ? <AddToPlaylistSheet song={addSong} onClose={() => setAddSong(null)} /> : null}
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  segmentWrap: { paddingBottom: 10 },
  tools: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 10 },
  sort: { color: colors.fg, fontSize: 13 },
  count: { color: colors.muted, fontSize: 12 },
  list: { paddingBottom: 16 },
  albumList: { paddingHorizontal: 20, paddingBottom: 20 },
  albumRow: { gap: 12, marginBottom: 18 },
  });
