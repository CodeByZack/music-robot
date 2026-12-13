import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronLeft } from 'lucide-react-native';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export function ScreenHeader({
  title,
  subtitle,
  right,
  onBack,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
  onBack?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={[styles.head, onBack && styles.headWithBack]}>
      {onBack ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回"
          hitSlop={6}
          onPress={onBack}
          style={({ pressed }) => [styles.back, pressed && { opacity: 0.55 }]}
        >
          <ChevronLeft size={24} color={colors.fg} strokeWidth={1.9} />
        </Pressable>
      ) : null}
      <View style={styles.copy}>
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.sub}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 20,
  },
  headWithBack: { alignItems: 'center' },
  back: { width: 34, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: 6 },
  copy: { flex: 1, minWidth: 0 },
  title: { color: colors.fg, fontSize: 30, lineHeight: 36, fontWeight: '700', letterSpacing: -0.6 },
  sub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 4 },
  });
