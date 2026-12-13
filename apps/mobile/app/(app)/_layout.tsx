import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Redirect, Stack } from 'expo-router';
import { useSession } from '@/lib/session';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export default function AppLayout() {
  const { ready, token } = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  if (!ready) {
    return (
      <View style={styles.fill}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  if (!token) return <Redirect href="/connect" />;

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.bg },
        animation: 'slide_from_right',
      }}
    >
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="album/[id]" />
      <Stack.Screen name="artist/[name]" />
      <Stack.Screen name="playlists/index" />
      <Stack.Screen name="playlist/[id]" />
      <Stack.Screen name="collection" />
      <Stack.Screen
        name="player"
        options={{
          // 播放页是完整页面；不用 AppleZoom，避免 iOS 18 zoom 白边。
          presentation: 'card',
          animation: 'fade_from_bottom',
          gestureDirection: 'vertical',
        }}
      />
      <Stack.Screen
        name="queue"
        options={{
          presentation: 'transparentModal',
          animation: 'slide_from_bottom',
          contentStyle: { backgroundColor: 'transparent' },
        }}
      />
    </Stack>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    fill: { flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' },
  });
