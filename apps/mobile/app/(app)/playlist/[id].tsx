import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { HeroScaffold } from '@/components/HeroScaffold';
import { Cover } from '@/components/Cover';
import { Button } from '@/components/Button';
import { TrackRow } from '@/components/TrackRow';
import { EmptyState, ErrorState, Skeleton } from '@/components/States';
import { useApi } from '@/lib/session';
import { usePlayer } from '@/lib/player';
import { useQuery } from '@/lib/queries';
import { useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export default function PlaylistDetailScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number(params.id);
  const api = useApi();
  const router = useRouter();
  const player = usePlayer();
  const styles = useThemedStyles(createStyles);
  const { data, loading, error, reload } = useQuery('playlist:' + id, () => api.playlists.get(id));
  const songs = data?.songs ?? [];

  function playAll(shuffle = false) {
    if (!songs.length) return;
    player.playList(songs, songs[0].id, shuffle ? 'shuffle' : undefined);
  }

  return (
    <HeroScaffold coverSongId={songs[0]?.id ?? null}>
      {loading && !data ? <Skeleton rows={6} /> : error ? <ErrorState message={error} onRetry={reload} /> : data ? (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.hero}>
            <Cover
              id={id}
              coverSongId={songs[0]?.id}
              size={220}
              borderRadius={18}
              label={data.playlist.name}
            />
            <Text style={styles.title} numberOfLines={2}>
              {data.playlist.name}
            </Text>
            <Text style={styles.sub}>{songs.length} 首</Text>
            {data.playlist.description ? (
              <Text style={styles.desc} numberOfLines={2}>
                {data.playlist.description}
              </Text>
            ) : null}
          </View>
          {songs.length ? (
            <View style={styles.actions}>
              <Button label="播放全部" onPress={() => playAll(false)} style={styles.playBtn} />
              <Button label="随机" variant="ghost" onPress={() => playAll(true)} style={styles.shuffleBtn} />
            </View>
          ) : null}
          {songs.length === 0 ? (
            <EmptyState title="歌单还是空的" hint="去曲库，点歌曲行尾的 ⋯ → 添加到歌单。" />
          ) : (
            songs.map((song, index) => (
              <TrackRow
                key={song.id}
                song={song}
                index={index}
                onPress={() => {
                  player.playList(songs, song.id);
                }}
              />
            ))
          )}
          <View style={{ height: 16 }} />
        </ScrollView>
      ) : null}
    </HeroScaffold>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  content: { paddingBottom: 20 },
  hero: { alignItems: 'center', paddingHorizontal: 20, paddingTop: 10, paddingBottom: 24 },
  title: {
    color: colors.fg,
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '700',
    letterSpacing: -0.6,
    marginTop: 22,
    textAlign: 'center',
  },
  sub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 7 },
  desc: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 8, textAlign: 'center', paddingHorizontal: 12 },
  actions: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, paddingBottom: 22 },
  playBtn: { flex: 1 },
  shuffleBtn: { width: 102 },
});
