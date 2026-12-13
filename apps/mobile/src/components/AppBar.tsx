import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export function AppBar({ title, right }: { title: string; right?: ReactNode }) {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.bar}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="返回"
        hitSlop={6}
        onPress={() => router.back()}
        style={({ pressed }) => [styles.back, pressed && { opacity: 0.55 }]}
      >
        <ChevronLeft size={22} color={colors.fg} strokeWidth={1.8} />
      </Pressable>
      <Text style={styles.title} numberOfLines={1}>
        {title}
      </Text>
      <View style={styles.right}>{right}</View>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  bar: { height: 48, flexDirection: 'row', alignItems: 'center', paddingRight: 8 },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, color: colors.fg, fontSize: 17, fontWeight: '600' },
  right: { minWidth: 44, alignItems: 'flex-end' },
  });
