import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Cover } from '@/components/Cover';
import { NextGlyph, PauseGlyph, PlayGlyph } from '@/components/TransportIcons';
import { usePlayer } from '@/lib/player';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export function MiniPlayer() {
  const router = useRouter();
  const { current, playing, toggle, next } = usePlayer();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);

  if (!current) return null;

  return (
    <View style={styles.wrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="打开播放页"
        onPress={() => router.navigate('/player')}
        style={styles.info}
      >
        <Cover id={current.id} size={42} borderRadius={8} label={current.album ?? current.title ?? undefined} />
        <View style={styles.text}>
          <Text style={styles.title} numberOfLines={1}>
            {current.title ?? '未知曲目'}
          </Text>
          <Text style={styles.sub} numberOfLines={1}>
            {current.artists ?? '未知歌手'}
          </Text>
        </View>
      </Pressable>
      <Pressable accessibilityLabel={playing ? '暂停' : '播放'} onPress={toggle} style={styles.btn}>
        {playing ? <PauseGlyph size={20} color={colors.fg} /> : <PlayGlyph size={20} color={colors.fg} />}
      </Pressable>
      <Pressable accessibilityLabel="下一首" onPress={next} style={styles.btn}>
        <NextGlyph size={18} color={colors.fg} />
      </Pressable>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: {
      height: 58,
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: 14,
      paddingRight: 6,
      backgroundColor: colors.card,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
    },
    info: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
    text: { flex: 1, minWidth: 0 },
    title: { color: colors.fg, fontSize: 14, lineHeight: 18, fontWeight: '600' },
    sub: { color: colors.muted, fontSize: 12, lineHeight: 16, marginTop: 1 },
    btn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  });
