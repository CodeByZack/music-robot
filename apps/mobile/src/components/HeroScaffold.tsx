import { useEffect, useState, type ReactNode } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { MiniPlayer } from '@/components/MiniPlayer';
import { useSession } from '@/lib/session';
import { authHeaders, mediaUrl } from '@/lib/media';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

/**
 * A 方向详情壳：整页模糊封面 + 底部渐隐 + 透明返回栏。
 * 内容自己滚，顶栏和 MiniPlayer 固定。
 */
export function HeroScaffold({
  coverSongId,
  right,
  children,
}: {
  coverSongId: number | null;
  right?: ReactNode;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { serverUrl, token } = useSession();
  const [uri, setUri] = useState<string | null>(null);

  useEffect(() => {
    setUri(
      serverUrl && coverSongId ? mediaUrl(serverUrl, '/api/songs/' + coverSongId + '/cover') : null,
    );
  }, [coverSongId, serverUrl]);

  return (
    <View style={styles.root}>
      {uri ? (
        <Image
          source={{ uri, headers: authHeaders(token) }}
          style={styles.backdrop}
          blurRadius={54}
          resizeMode="cover"
        />
      ) : null}
      <View style={styles.dim} />
      <LinearGradient colors={['transparent', colors.bg]} style={styles.fade} />

      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.topbar}>
          <Pressable onPress={() => router.back()} style={styles.back} accessibilityLabel="返回">
            <ChevronLeft size={24} color={colors.fg} strokeWidth={1.9} />
          </Pressable>
          <View style={styles.right}>{right}</View>
        </View>
        <View style={styles.body}>{children}</View>
      </SafeAreaView>

      <View style={{ paddingBottom: insets.bottom, backgroundColor: colors.bg }}>
        <MiniPlayer />
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    backdrop: { position: 'absolute', top: 0, left: 0, right: 0, height: 520, opacity: 0.55 },
    dim: { position: 'absolute', top: 0, left: 0, right: 0, height: 520, backgroundColor: colors.heroDim },
    fade: { position: 'absolute', top: 260, left: 0, right: 0, height: 300 },
    safe: { flex: 1 },
    topbar: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    right: { minWidth: 44, alignItems: 'flex-end', paddingRight: 8 },
    body: { flex: 1 },
  });
