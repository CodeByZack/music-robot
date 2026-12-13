import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { AlbumSummary } from '@music-robot/core';
import { Cover } from '@/components/Cover';
import { useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { radius } from '@/theme';

export function AlbumCard({
  album,
  onPress,
  width,
  showCount = true,
}: {
  album: AlbumSummary;
  onPress: () => void;
  width: number;
  showCount?: boolean;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={album.name}
      onPress={onPress}
      style={({ pressed }) => [{ width }, pressed && { opacity: 0.75 }]}
    >
      <Cover
        id={album.id}
        coverSongId={album.cover_song_id}
        size={width}
        borderRadius={radius.lg}
        label={album.name}
      />
      <Text style={styles.title} numberOfLines={1}>
        {album.name}
      </Text>
      <Text style={styles.sub} numberOfLines={1}>
        {(album.album_artist ?? '未知歌手') + (showCount ? ' · ' + album.song_count + ' 首' : '')}
      </Text>
    </Pressable>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    title: { color: colors.fg, fontSize: 15, lineHeight: 21, fontWeight: '600', marginTop: 9 },
    sub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
  });
