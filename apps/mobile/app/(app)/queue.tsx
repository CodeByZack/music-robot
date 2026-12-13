import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Volume2, X } from 'lucide-react-native';
import type { Song } from '@music-robot/core';
import { Cover } from '@/components/Cover';
import { usePlayer } from '@/lib/player';
import { radius } from '@/theme';
import { mmss } from '@/lib/format';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export default function QueueScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const player = usePlayer();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const queue = player.queue;
  // 队列只展示「当前 + 即将播放」；历史留在播放页/历史页，避免一个大列表混在一起。
  const songs = queue
    ? queue.order
        .slice(queue.cursor)
        .map((idx) => queue.trackIds[idx])
        .map((id): Song | null => (id === undefined ? null : player.songs[id] ?? null))
        .filter((song): song is Song => !!song)
    : [];

  return (
    <View style={styles.overlay}>
      <Pressable style={styles.backdrop} onPress={() => router.back()} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}>
        <View style={styles.handle} />
        <View style={styles.head}>
          <Text style={styles.title}>
            播放队列 <Text style={styles.count}>{songs.length} 首</Text>
          </Text>
          <View style={styles.headActions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                player.clear();
                router.back();
              }}
            >
              <Text style={styles.link}>清空</Text>
            </Pressable>
            <Pressable onPress={() => router.back()} accessibilityLabel="关闭" style={styles.close}>
              <X size={18} color={colors.fg} strokeWidth={2} />
            </Pressable>
          </View>
        </View>
        <FlatList
          data={songs}
          keyExtractor={(item) => String(item.id)}
          style={styles.list}
          renderItem={({ item, index }) => {
            const active = player.current?.id === item.id;
            return (
              <View>
                {index === 0 ? <Text style={styles.groupLabel}>正在播放</Text> : null}
                {index === 1 ? <Text style={styles.groupLabel}>即将播放</Text> : null}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    player.jumpTo(item.id);
                    router.back();
                  }}
                  style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.secondary }]}
                >
                  <Cover id={item.id} size={36} borderRadius={6} label={item.album ?? item.title ?? undefined} />
                  <View style={styles.grow}>
                    <Text style={[styles.rowTitle, active && { color: colors.primary }]} numberOfLines={1}>
                      {item.title ?? '未知曲目'}
                    </Text>
                    <Text style={styles.rowSub} numberOfLines={1}>
                      {item.artists ?? '未知歌手'}
                    </Text>
                  </View>
                  {active ? (
                    <Volume2 size={16} color={colors.primary} strokeWidth={1.8} />
                  ) : (
                    <Text style={styles.dur}>{mmss(item.duration_ms)}</Text>
                  )}
                </Pressable>
              </View>
            );
          }}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.rowSub}>队列是空的</Text>
            </View>
          }
        />
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    overlay: { flex: 1, backgroundColor: 'transparent' },
    backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.58)' },
    sheet: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      height: '70%',
      backgroundColor: colors.card,
      borderTopLeftRadius: radius.sheet,
      borderTopRightRadius: radius.sheet,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
    },
    handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: colors.input, marginTop: 8 },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 16 },
    title: { color: colors.fg, fontSize: 22, fontWeight: '700', letterSpacing: -0.3 },
    count: { color: colors.muted, fontSize: 13, fontWeight: '400' },
    headActions: { flexDirection: 'row', alignItems: 'center', gap: 14 },
    link: { color: colors.muted, fontSize: 14 },
    close: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
    list: { flex: 1 },
    groupLabel: { color: colors.muted, fontSize: 12, letterSpacing: 0.4, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 4 },
    row: { height: 68, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20 },
    grow: { flex: 1, minWidth: 0 },
    rowTitle: { color: colors.fg, fontSize: 15, lineHeight: 21, fontWeight: '500' },
    rowSub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
    dur: { color: colors.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
    empty: { paddingVertical: 40, alignItems: 'center' },
  });
