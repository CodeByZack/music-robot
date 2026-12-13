import { Tabs } from 'expo-router';
import { AppTabBar } from '@/components/AppTabBar';
import { useTheme } from '@/lib/theme-mode';

export default function TabsLayout() {
  const { colors } = useTheme();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: colors.bg },
      }}
      tabBar={(props) => <AppTabBar {...props} />}
    >
      <Tabs.Screen name="index" options={{ title: '首页' }} />
      <Tabs.Screen name="library" options={{ title: '曲库' }} />
      <Tabs.Screen name="search" options={{ title: '搜索' }} />
      <Tabs.Screen name="me" options={{ title: '我的' }} />
    </Tabs>
  );
}
