import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { ReactNode } from 'react';
import { useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export function IconButton({
  children,
  onPress,
  label,
  size = 44,
  active = false,
  style,
}: {
  children: ReactNode;
  onPress?: () => void;
  label: string;
  size?: number;
  active?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        { width: size, height: size },
        pressed && { opacity: 0.55 },
        style,
      ]}
    >
      <View style={active ? { opacity: 1 } : { opacity: 0.85 }}>{children}</View>
    </Pressable>
  );
}

// IconButton 自身不用颜色令牌：颜色由传进来的图标决定。
const createStyles = (_colors: ThemeColors) =>
  StyleSheet.create({
    base: { alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  });
