import { LogBox, StatusBar } from 'react-native';
import { Stack } from 'expo-router';

LogBox.ignoreLogs(['Cannot update lock screen metadata']);
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SessionProvider } from '@/lib/session';
import { ThemeModeProvider, useTheme } from '@/lib/theme-mode';
import { PlayerProvider } from '@/lib/player';
import { ToastProvider } from '@/components/Toast';

function ThemedNavigation() {
  const { colors, scheme } = useTheme();
  return (
    <>
      <StatusBar barStyle={scheme === 'light' ? 'dark-content' : 'light-content'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.bg },
          statusBarStyle: scheme === 'light' ? 'dark' : 'light',
          animation: 'slide_from_right',
        }}
      >
        <Stack.Screen name="index" options={{ animation: 'fade' }} />
        <Stack.Screen name="connect" options={{ animation: 'fade' }} />
        <Stack.Screen name="(app)" />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeModeProvider>
        <SessionProvider>
          <PlayerProvider>
            <ToastProvider>
              <ThemedNavigation />
            </ToastProvider>
          </PlayerProvider>
        </SessionProvider>
      </ThemeModeProvider>
    </SafeAreaProvider>
  );
}
