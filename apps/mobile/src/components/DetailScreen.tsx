import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { AppBar } from '@/components/AppBar';
import { MiniPlayer } from '@/components/MiniPlayer';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

/** 详情页外壳：顶栏 + 内容 + 底部 MiniPlayer（安全区上方）。 */
export function DetailScreen({
  title,
  right,
  children,
  withMini = true,
  large = false,
}: {
  title: string;
  right?: ReactNode;
  children: ReactNode;
  withMini?: boolean;
  large?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      {large ? (
        <ScreenHeader title={title} right={right} onBack={() => router.back()} />
      ) : (
        <AppBar title={title} right={right} />
      )}
      <View style={styles.body}>{children}</View>
      {withMini ? (
        <View style={{ paddingBottom: insets.bottom, backgroundColor: colors.bg }}>
          <MiniPlayer />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    body: { flex: 1 },
  });
