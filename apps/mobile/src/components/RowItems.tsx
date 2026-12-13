import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronRight } from 'lucide-react-native';
import type { ArtistRow as ArtistRowData, Playlist } from '@music-robot/core';
import { Cover } from '@/components/Cover';
import { ArtistAvatar } from '@/components/ArtistAvatar';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { radius } from '@/theme';

export function ArtistRow({ artist, onPress }: { artist: ArtistRowData; onPress: () => void }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={artist.name}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.secondary }]}
    >
      {artist.cover_song_id ? (
        <Cover
          id={artist.cover_song_id}
          coverSongId={artist.cover_song_id}
          size={44}
          borderRadius={radius.full}
          label={artist.name}
        />
      ) : (
        <ArtistAvatar name={artist.name} size={44} />
      )}
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1}>
          {artist.name}
        </Text>
        <Text style={styles.sub}>{artist.song_count} 首歌曲</Text>
      </View>
      <ChevronRight size={16} color={colors.muted} strokeWidth={1.8} />
    </Pressable>
  );
}

export function PlaylistRow({ playlist, count, onPress }: { playlist: Playlist; count?: number; onPress: () => void }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={playlist.name}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.secondary }]}
    >
      <Cover id={playlist.id + 20} size={52} borderRadius={radius.md} label={playlist.name} />
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1}>
          {playlist.name}
        </Text>
        <Text style={styles.sub}>{count === undefined ? '歌单' : count + ' 首'}</Text>
      </View>
      <ChevronRight size={16} color={colors.muted} strokeWidth={1.8} />
    </Pressable>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    row: { height: 68, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20 },
    text: { flex: 1, minWidth: 0 },
    title: { color: colors.fg, fontSize: 15, lineHeight: 21, fontWeight: '500' },
    sub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
  });
