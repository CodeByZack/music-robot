import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Song } from '@music-robot/core';
import { MoreHorizontal } from 'lucide-react-native';
import { Cover } from '@/components/Cover';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { mmss } from '@/lib/format';

export function SongRow({
  song,
  onPress,
  onMore,
  active,
  trailing,
  showDuration = true,
}: {
  song: Song;
  onPress: () => void;
  onMore?: () => void;
  active?: boolean;
  trailing?: ReactNode;
  showDuration?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={(song.title ?? '未知曲目') + ' - ' + (song.artists ?? '未知歌手')}
        onPress={onPress}
        style={({ pressed }) => [styles.main, pressed && { backgroundColor: colors.secondary }]}
      >
        <Cover id={song.id} size={44} label={song.album ?? song.title ?? undefined} />
        <View style={styles.text}>
          <Text style={[styles.title, active && { color: colors.primary }]} numberOfLines={1}>
            {song.title ?? '未知曲目'}
          </Text>
          <Text style={styles.sub} numberOfLines={1}>
            {song.artists ?? '未知歌手'}
            {active ? ' · 正在播放' : ''}
          </Text>
        </View>
        {showDuration ? <Text style={styles.dur}>{mmss(song.duration_ms)}</Text> : null}
      </Pressable>
      {trailing}
      {onMore ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="更多操作"
          hitSlop={6}
          onPress={onMore}
          style={({ pressed }) => [styles.more, pressed && { opacity: 0.55 }]}
        >
          <MoreHorizontal size={20} color={colors.muted} strokeWidth={1.8} />
        </Pressable>
      ) : null}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    row: {
      height: 68,
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: 20,
      paddingRight: 8,
      gap: 4,
    },
    main: { flex: 1, minWidth: 0, height: '100%', flexDirection: 'row', alignItems: 'center', gap: 12 },
    text: { flex: 1, minWidth: 0 },
    title: { color: colors.fg, fontSize: 15, lineHeight: 21, fontWeight: '500' },
    sub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
    dur: { color: colors.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
    more: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  });
