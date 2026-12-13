import { useEffect, useState, useSyncExternalStore } from 'react';
import { Image, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSession } from '@/lib/session';
import { authHeaders, cacheCover, getCachedCoverUri, getCoverCacheVersion, mediaUrl, subscribeCoverCache } from '@/lib/media';
import { useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { coverPalette } from '@/theme';

/**
 * 封面：真实封面 404 / 没登录 / 加载失败时回落到「按 id 派生的渐变 + 首字」。
 * 用 RN 自带 Image（不是 expo-image），省掉 SDWebImage + 3 个 coder 的原生依赖。
 */
export function Cover({
  id,
  coverSongId,
  size,
  borderRadius = 8,
  label,
  style,
  cache = false,
}: {
  id: number;
  coverSongId?: number | null;
  size?: number;
  borderRadius?: number;
  label?: string;
  style?: StyleProp<ViewStyle>;
  cache?: boolean;
}) {
  const { serverUrl, token } = useSession();
  const [failed, setFailed] = useState(false);
  const [cachedUri, setCachedUri] = useState<string | null>(() =>
    cache ? getCachedCoverUri(coverSongId ?? id) : null,
  );
  const cacheVersion = useSyncExternalStore(subscribeCoverCache, getCoverCacheVersion, getCoverCacheVersion);
  const styles = useThemedStyles(createStyles);

  useEffect(() => {
    setFailed(false);
    setCachedUri(cache ? getCachedCoverUri(coverSongId ?? id) : null);
  }, [cache, cacheVersion, coverSongId, id]);

  const coverId = coverSongId ?? (coverSongId === null ? null : id);
  const remoteUri = serverUrl && coverId ? mediaUrl(serverUrl, '/api/songs/' + coverId + '/cover') : null;
  const uri = remoteUri ? remoteUri + '?v=' + cacheVersion : null;
  const initial = (label ?? '').trim().charAt(0);
  const [from, to] = coverPalette(id);

  useEffect(() => {
    if (!cache || !serverUrl || !coverId) return;
    let alive = true;
    const local = getCachedCoverUri(coverId);
    if (local) setCachedUri(local);
    else {
      void cacheCover(serverUrl, token, coverId).then((downloaded) => {
        if (alive && downloaded) setCachedUri(downloaded);
      });
    }
    return () => {
      alive = false;
    };
  }, [cache, coverId, serverUrl, token, cacheVersion]);

  return (
    <View style={[styles.wrap, { width: size, height: size, borderRadius }, style]}>
      <LinearGradient
        colors={[from, to]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      {!cache || initial ? (
        <View style={styles.center}>
          <Text style={{ color: 'rgba(255,255,255,0.45)', fontWeight: '500', fontSize: (size ?? 44) * 0.4 }}>
            {initial || '♪'}
          </Text>
        </View>
      ) : null}
      {uri && !failed ? (
        <Image
          source={cachedUri ? { uri: cachedUri } : { uri, headers: authHeaders(token) }}
          style={[StyleSheet.absoluteFill, { borderRadius }]}
          resizeMode="cover"
          fadeDuration={0}
          onError={() => setFailed(true)}
        />
      ) : null}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: { backgroundColor: colors.secondary, overflow: 'hidden' },
    center: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  });
