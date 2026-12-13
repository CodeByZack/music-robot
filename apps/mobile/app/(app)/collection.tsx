import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Heart } from 'lucide-react-native';
import type { Song } from '@music-robot/core';
import { DetailScreen } from '@/components/DetailScreen';
import { Segmented } from '@/components/Segmented';
import { SongRow } from '@/components/SongRow';
import { Cover } from '@/components/Cover';
import { EmptyState, ErrorState, Skeleton } from '@/components/States';
import { useApi } from '@/lib/session';
import { usePlayer } from '@/lib/player';
import { useQuery } from '@/lib/queries';
import { useToast } from '@/components/Toast';
import { dayLabel, timeOf } from '@/lib/format';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

type Tab = 'favorites' | 'history';

export default function CollectionScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const api = useApi();
  const router = useRouter();
  const player = usePlayer();
  const toast = useToast();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [tab, setTab] = useState<Tab>(params.tab === 'history' ? 'history' : 'favorites');

  const favorites = useQuery('collection-favorites', () => api.favorites.list());
  const history = useQuery('collection-history', () => api.history.list({ limit: 100 }));

  const favSongs = favorites.data?.items ?? [];
  const historyGroups = useMemo(() => {
    const groups: Array<{ day: string; items: NonNullable<typeof history.data>['items'] }> = [];
    for (const entry of history.data?.items ?? []) {
      if (!entry.song) continue;
      const day = dayLabel(entry.played_at);
      const last = groups[groups.length - 1];
      if (last && last.day === day) last.items.push(entry);
      else groups.push({ day, items: [entry] });
    }
    return groups;
  }, [history.data]);

  function playFavorites(song: Song) {
    player.playList(favSongs, song.id);
  }

  return (
    <DetailScreen title="收藏与历史" large>
      <View style={styles.segmentWrap}>
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'favorites', label: '收藏' },
            { value: 'history', label: '最近播放' },
          ]}
        />
      </View>

      {tab === 'favorites' ? (
        favorites.loading && !favorites.data ? (
          <Skeleton rows={5} />
        ) : favorites.error ? (
          <ErrorState message={favorites.error} onRetry={favorites.reload} />
        ) : favSongs.length === 0 ? (
          <EmptyState title="还没有收藏" hint="在歌曲行上点心形，收藏会出现在这里。再往下走，会有惊喜。" actionLabel="去曲库" onAction={() => router.push('/library')} />
        ) : (
          <ScrollView contentContainerStyle={styles.list}>
            <View style={styles.tools}>
              <Text style={styles.count}>{favSongs.length} 首</Text>
              <Pressable accessibilityRole="button" onPress={() => favSongs.length && playFavorites(favSongs[0])}>
                <Text style={styles.link}>全部播放</Text>
              </Pressable>
            </View>
            {favSongs.map((song) => (
              <SongRow
                key={song.id}
                song={song}
                active={player.current?.id === song.id}
                onPress={() => playFavorites(song)}
                trailing={
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="取消收藏"
                    hitSlop={6}
                    onPress={() => {
                      void api.favorites
                        .remove(song.id)
                        .then(() => {
                          toast('已取消收藏');
                          favorites.reload();
                        })
                        .catch(() => toast('没取消掉，稍后再试'));
                    }}
                    style={styles.heart}
                  >
                    <Heart size={20} color={colors.primary} fill={colors.primary} strokeWidth={1.8} />
                  </Pressable>
                }
              />
            ))}
            <View style={{ height: 16 }} />
          </ScrollView>
        )
      ) : history.loading && !history.data ? (
        <Skeleton rows={6} />
      ) : history.error ? (
        <ErrorState message={history.error} onRetry={history.reload} />
      ) : historyGroups.length === 0 ? (
        <EmptyState title="还没有播放记录" hint="随便播一首歌，历史会按天出现在这里。" actionLabel="去曲库" onAction={() => router.push('/library')} />
      ) : (
        <ScrollView contentContainerStyle={styles.list}>
          {historyGroups.map((group) => (
            <View key={group.day} style={styles.group}>
              <Text style={styles.day}>{group.day}</Text>
              {group.items.map((entry) => {
                const song = entry.song as Song;
                return (
                  <Pressable
                    key={entry.id}
                    accessibilityRole="button"
                    accessibilityLabel={song.title ?? '未知曲目'}
                    onPress={() => {
                      const list = history.data?.items.flatMap((item) => (item.song ? [item.song] : [])) ?? [];
                      player.playList(list, song.id);
                    }}
                    style={({ pressed }) => [styles.historyRow, pressed && { backgroundColor: colors.secondary }]}
                  >
                    <Cover id={song.id} size={44} label={song.album ?? song.title ?? undefined} />
                    <View style={styles.grow}>
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {song.title ?? '未知曲目'}
                      </Text>
                      <Text style={styles.rowSub} numberOfLines={1}>
                        {song.artists ?? '未知歌手'}
                      </Text>
                    </View>
                    <Text style={styles.time}>{timeOf(entry.played_at)}</Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
          <View style={{ height: 16 }} />
        </ScrollView>
      )}
    </DetailScreen>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  segmentWrap: { paddingTop: 0, paddingBottom: 12 },
  list: { paddingBottom: 8 },
  tools: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 20, paddingBottom: 8 },
  count: { color: colors.muted, fontSize: 13 },
  link: { color: colors.fg, fontSize: 13, fontWeight: '500' },
  heart: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  group: { marginBottom: 8 },
  day: { color: colors.fg, fontSize: 18, fontWeight: '700', paddingHorizontal: 20, paddingTop: 12, paddingBottom: 6 },
  historyRow: { height: 68, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20 },
  grow: { flex: 1, minWidth: 0 },
  rowTitle: { color: colors.fg, fontSize: 15, lineHeight: 21, fontWeight: '500' },
  rowSub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
  time: { color: colors.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
});
