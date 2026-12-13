import { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { HeroScaffold } from '@/components/HeroScaffold';
import { Cover } from '@/components/Cover';
import { Button } from '@/components/Button';
import { TrackRow } from '@/components/TrackRow';
import { AlbumCard } from '@/components/Cards';
import { ErrorState, Skeleton } from '@/components/States';
import { useApi } from '@/lib/session';
import { usePlayer } from '@/lib/player';
import { useQuery } from '@/lib/queries';
import { albumHref } from '@/lib/nav';
import { radius } from '@/theme';
import { useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export default function ArtistScreen() {
  const params = useLocalSearchParams<{ name: string }>();
  const name = params.name ?? '';
  const api = useApi();
  const router = useRouter();
  const player = usePlayer();
  const styles = useThemedStyles(createStyles);
  const { data, loading, error, reload } = useQuery('artist:' + name, () => api.artists.get(name));

  const songs = useMemo(() => {
    // 同名、同专辑、同时长的文件往往是重复扫描；不同现场/版本仍应保留。
    const seen = new Set<string>();
    return (data?.songs ?? []).filter((song) => {
      const key =
        song.title && song.album
          ? song.title + '|' + song.album + '|' + (song.duration_ms ?? 0)
          : 'id:' + song.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [data]);

  function playAll() {
    if (!songs.length) return;
    player.playList(songs, songs[0].id);
  }

  return (
    <HeroScaffold coverSongId={songs[0]?.id ?? null}>
      {loading && !data ? <Skeleton rows={6} /> : error ? <ErrorState message={error} onRetry={reload} /> : data ? (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.hero}>
            <Cover
              id={name.length}
              coverSongId={songs[0]?.id}
              size={124}
              borderRadius={radius.full}
              label={name}
            />
            <Text style={styles.title}>{name}</Text>
            <Text style={styles.sub}>{songs.length} 首歌曲 · {data.albums.length} 张专辑</Text>
          </View>
          <View style={styles.actions}>
            <Button label="播放全部" onPress={playAll} style={styles.playBtn} />
          </View>
          {songs.length ? <Text style={styles.section}>歌曲</Text> : null}
          {songs.slice(0, 5).map((song, index) => (
            <TrackRow
              key={song.id}
              song={song}
              index={index}
              onPress={() => {
                player.playList(songs, song.id);
              }}
            />
          ))}
          {data.albums.length ? <Text style={styles.section}>专辑</Text> : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.albums}>
            {data.albums.map((album) => (
              <AlbumCard
                key={album.id}
                album={album}
                width={120}
                onPress={() => router.push(albumHref(album.id))}
              />
            ))}
          </ScrollView>
          <View style={{ height: 16 }} />
        </ScrollView>
      ) : null}
    </HeroScaffold>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  content: { paddingBottom: 20 },
  hero: { alignItems: 'center', paddingHorizontal: 20, paddingTop: 12, paddingBottom: 24 },
  title: {
    color: colors.fg,
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '700',
    letterSpacing: -0.6,
    marginTop: 18,
  },
  sub: { color: colors.muted, fontSize: 14, lineHeight: 20, marginTop: 6 },
  actions: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, paddingBottom: 22 },
  playBtn: { flex: 1 },
  section: {
    color: colors.fg,
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 8,
  },
  albums: { gap: 14, paddingHorizontal: 20, paddingVertical: 10 },
});
