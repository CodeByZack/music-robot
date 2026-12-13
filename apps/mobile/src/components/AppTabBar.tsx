import { Pressable, StyleSheet, Text, View } from 'react-native';
import { House, Layers, Search, UserRound } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MiniPlayer } from '@/components/MiniPlayer';
import { layout } from '@/theme';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

const TABS: Record<string, { label: string; Icon: typeof House }> = {
  index: { label: '首页', Icon: House },
  library: { label: '曲库', Icon: Layers },
  search: { label: '搜索', Icon: Search },
  me: { label: '我的', Icon: UserRound },
};

/** 自定义 TabBar：MiniPlayer 在上，4 个 Tab 在下（49 + 安全区）。 */
export function AppTabBar({
  state,
  navigateToTab,
}: {
  state: any;
  navigateToTab?: (routeKey: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const active = state.routes[state.index]?.name;
  return (
    <View style={styles.dock}>
      <MiniPlayer />
      <View style={[styles.bar, { height: layout.tabBar + insets.bottom, paddingBottom: insets.bottom }]}>
        {state.routes.map((route: { key: string; name: string }) => {
          const tab = TABS[route.name];
          if (!tab) return null;
          const focused = route.name === active;
          const Icon = tab.Icon;
          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={tab.label}
              onPress={() => navigateToTab?.(route.key)}
              style={styles.item}
            >
              <Icon size={22} color={focused ? colors.fg : colors.muted} strokeWidth={1.8} />
              <Text style={[styles.label, focused && { color: colors.fg }]}>{tab.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  dock: { backgroundColor: colors.bg },
  bar: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.bg,
  },
  item: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  label: { color: colors.muted, fontSize: 10, lineHeight: 14 },
  });
