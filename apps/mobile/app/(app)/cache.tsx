import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Play } from 'lucide-react-native';
import type { Song } from '@music-robot/core';
import { ScreenHeader } from '@/components/ScreenHeader';
import { Button } from '@/components/Button';
import { Cover } from '@/components/Cover';
import { EmptyState } from '@/components/States';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { usePlayer } from '@/lib/player';
import { bumpCoverCacheVersion } from '@/lib/media';
import { clearQueryCache } from '@/lib/query-cache';
import { clearAudioCache, listCachedAudio, type CachedAudio } from '@/lib/audio-cache';
import { useToast } from '@/components/Toast';

function toSong(item: CachedAudio): Song {
  return {
    id: item.id,
    album_id: item.album_id ?? null,
    album: item.album ?? null,
    title: item.title ?? null,
    artists: item.artists ?? null,
    album_artist: null,
    year: null,
    genres: null,
    track: null,
    disc: null,
    duration_ms: item.duration_ms ?? null,
    bitrate_bps: item.bitrate_bps ?? null,
    format: item.format ?? null,
    file_size: item.bytes,
    scrape_status: 'done' as Song['scrape_status'],
    ad_tags: false,
  };
}

export default function CacheScreen() {
  const router = useRouter();
  const toast = useToast();
  const player = usePlayer();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [items, setItems] = useState<CachedAudio[]>([]);

  useEffect(() => {
    void listCachedAudio().then(setItems);
  }, []);

  const total = useMemo(() => items.reduce((sum, item) => sum + item.bytes, 0), [items]);

  function play(item: CachedAudio) {
    player.playList(items.map(toSong), item.id);
    router.push('/player');
  }

  async function clear() {
    await clearAudioCache();
    clearQueryCache();
    bumpCoverCacheVersion();
    setItems([]);
    toast('缓存已清理');
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader
        title="缓存"
        subtitle={items.length > 0 ? items.length + ' 首 · ' + formatBytes(total) : '封面、音频与歌词'}
        onBack={() => router.back()}
      />
      {items.length === 0 ? (
        <EmptyState title="还没有缓存歌曲" hint="播放几首歌后，会自动缓存当前和后面的歌曲。" />
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          {items.map((item) => (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={'播放 ' + (item.title ?? '歌曲')}
              onPress={() => play(item)}
              style={({ pressed }) => [styles.row, pressed && { opacity: 0.65 }]}
            >
              <Cover id={item.id} size={48} borderRadius={10} label={item.title ?? undefined} />
              <View style={styles.copy}>
                <Text style={styles.title} numberOfLines={1}>
                  {item.title ?? '歌曲 #' + item.id}
                </Text>
                <Text style={styles.sub} numberOfLines={1}>
                  {item.artists ?? '未知歌手'}
                </Text>
              </View>
              <View style={styles.metaWrap}>
                <Text style={styles.meta}>
                  {(item.format ?? 'audio').toUpperCase()} · {formatBytes(item.bytes)}
                </Text>
                <Play size={15} color={colors.muted} strokeWidth={1.8} />
              </View>
            </Pressable>
          ))}
          <Button label="清空缓存" variant="ghost" onPress={() => void clear()} style={styles.clear} />
        </ScrollView>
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
    row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, gap: 12 },
    copy: { flex: 1, minWidth: 0 },
    title: { color: colors.fg, fontSize: 15, lineHeight: 21, fontWeight: '600' },
    sub: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 2 },
    metaWrap: { alignItems: 'flex-end', gap: 5 },
    meta: { color: colors.muted, fontSize: 11 },
    clear: { marginTop: 24 },
  });
