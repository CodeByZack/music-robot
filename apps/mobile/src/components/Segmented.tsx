import { Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { radius } from '@/theme';
import { useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  small,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
  small?: boolean;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[styles.wrap, small && styles.smallWrap]}
    >
      {options.map((opt) => {
        const on = opt.value === value;
        return (
          <Pressable
            key={opt.value}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(opt.value)}
            style={[styles.item, small && styles.smallItem, on && styles.itemOn]}
          >
            <Text style={[styles.label, small && styles.smallLabel, on && styles.labelOn]}>
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  wrap: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, paddingVertical: 2 },
  smallWrap: { paddingVertical: 0 },
  item: {
    minWidth: 64,
    height: 34,
    paddingHorizontal: 16,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallItem: { minWidth: 56, height: 30, paddingHorizontal: 12 },
  itemOn: { backgroundColor: colors.secondary },
  label: { color: colors.muted, fontSize: 14, fontWeight: '500' },
  smallLabel: { fontSize: 13 },
  labelOn: { color: colors.fg, fontWeight: '600' },
  });
