import { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { ScreenHeader } from '@/components/ScreenHeader';
import { Button } from '@/components/Button';
import { EmptyState } from '@/components/States';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { clearAudioCache, listCachedAudio, type CachedAudio } from '@/lib/audio-cache';
import { useToast } from '@/components/Toast';

export default function CacheScreen() {
  const router = useRouter();
  const toast = useToast();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [items, setItems] = useState<CachedAudio[]>([]);

  useEffect(() => {
    void listCachedAudio().then(setItems);
  }, []);

  const total = useMemo(() => items.reduce((sum, item) => sum + item.bytes, 0), [items]);

  async function clear() {
    await clearAudioCache();
    setItems([]);
    toast('已清空缓存歌曲');
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader
        title="已缓存歌曲"
        subtitle={items.length > 0 ? items.length + ' 首 · ' + formatBytes(total) : '边听边存，离线也能播放'}
        onBack={() => router.back()}
      />
      {items.length === 0 ? (
        <EmptyState title="还没有缓存歌曲" hint="播放几首歌后，会自动缓存当前和后面的歌曲。" />
      ) : (
        <>
          <ScrollView contentContainerStyle={styles.content}>
            {items.map((item) => (
              <View key={item.id} style={styles.row}>
                <View style={styles.copy}>
                  <Text style={styles.title} numberOfLines={1}>
                    {item.title ?? '歌曲 #' + item.id}
                  </Text>
                  <Text style={styles.sub} numberOfLines={1}>
                    {item.artists ?? '未知歌手'}
                  </Text>
                </View>
                <Text style={styles.meta}>
                  {(item.format ?? 'audio').toUpperCase()} · {formatBytes(item.bytes)}
                </Text>
              </View>
            ))}
            <Button label="清空已缓存歌曲" variant="ghost" onPress={() => void clear()} style={styles.clear} />
          </ScrollView>
        </>
      )}
    </SafeAreaView>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1) + ' MB';
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    content: { paddingHorizontal: 20, paddingBottom: 32 },
    row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, gap: 12 },
    copy: { flex: 1, minWidth: 0 },
    title: { color: colors.fg, fontSize: 15, lineHeight: 21, fontWeight: '600' },
    sub: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 2 },
    meta: { color: colors.muted, fontSize: 11 },
    clear: { marginTop: 24 },
  });
