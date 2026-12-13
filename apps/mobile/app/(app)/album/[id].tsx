import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { HeroScaffold } from '@/components/HeroScaffold';
import { Cover } from '@/components/Cover';
import { Button } from '@/components/Button';
import { TrackRow } from '@/components/TrackRow';
import { ErrorState, Skeleton } from '@/components/States';
import { useApi } from '@/lib/session';
import { usePlayer } from '@/lib/player';
import { useQuery } from '@/lib/queries';
import { useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export default function AlbumScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number(params.id);
  const api = useApi();
  const router = useRouter();
  const player = usePlayer();
  const styles = useThemedStyles(createStyles);
  const { data, loading, error, reload } = useQuery('album:' + id, () => api.albums.get(id));

  const songs = data?.songs ?? [];
  const coverId = songs[0]?.id ?? null;

  function playAll() {
    if (!songs.length) return;
    player.playList(songs, songs[0].id);
  }

  function shuffle() {
    if (!songs.length) return;
    player.playList(songs, songs[0].id, 'shuffle');
  }

  return (
    <HeroScaffold coverSongId={coverId}>
      {loading && !data ? <Skeleton rows={6} /> : error ? <ErrorState message={error} onRetry={reload} /> : data ? (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.hero}>
            <Cover id={id} coverSongId={coverId} size={220} borderRadius={18} label={data.album.name} />
            <Text style={styles.title}>{data.album.name}</Text>
            <Text style={styles.sub}>{data.album.album_artist ?? '未知歌手'}</Text>
            <Text style={styles.cap}>
              {(data.album.year ? data.album.year + ' · ' : '') + songs.length + ' 首'}
            </Text>
          </View>
          <View style={styles.actions}>
            <Button label="播放全部" onPress={playAll} style={styles.playBtn} />
            <Button label="随机" variant="ghost" onPress={shuffle} style={styles.shuffleBtn} />
          </View>
          <View>
            {songs.map((song, index) => (
              <TrackRow
                key={song.id}
                song={song}
                index={index}
                onPress={() => {
                  player.playList(songs, song.id);
                }}
              />
            ))}
          </View>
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
  sub: { color: colors.muted, fontSize: 14, lineHeight: 20, marginTop: 8 },
  cap: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 3 },
  actions: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, paddingBottom: 22 },
  playBtn: { flex: 1 },
  shuffleBtn: { width: 102 },
});
