import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Song } from '@music-robot/core';
import { usePlayer } from '@/lib/player';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { mmss } from '@/lib/format';

export function TrackRow({
  song,
  index,
  onPress,
}: {
  song: Song;
  index: number;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const player = usePlayer();
  const active = player.current?.id === song.id;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={song.title ?? '未知曲目'}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.secondary }]}
    >
      <Text style={[styles.index, active && { color: colors.primary }]}>
        {String(index + 1).padStart(2, '0')}
      </Text>
      <View style={styles.text}>
        <Text style={[styles.title, active && { color: colors.primary }]} numberOfLines={1}>
          {song.title ?? '未知曲目'}
        </Text>
        <Text style={styles.sub} numberOfLines={1}>
          {song.artists ?? '未知歌手'}
        </Text>
      </View>
      <Text style={styles.dur}>{mmss(song.duration_ms)}</Text>
    </Pressable>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    row: { height: 68, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20 },
    index: { width: 24, color: colors.muted, fontSize: 13, fontVariant: ['tabular-nums'] },
    text: { flex: 1, minWidth: 0 },
    title: { color: colors.fg, fontSize: 15, lineHeight: 21, fontWeight: '500' },
    sub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
    dur: { color: colors.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
  });
