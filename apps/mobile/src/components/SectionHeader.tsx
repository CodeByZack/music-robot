import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

/** 统一的区块头：左侧标题，右侧「全部」动作。 */
export function SectionHeader({
  title,
  action = '全部',
  onPress,
}: {
  title: string;
  action?: string;
  onPress?: () => void;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.row}>
      <Text style={styles.title}>{title}</Text>
      {onPress ? (
        <Pressable accessibilityRole="button" onPress={onPress}>
          <Text style={styles.link}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  title: { color: colors.fg, fontSize: 20, lineHeight: 26, fontWeight: '700', letterSpacing: -0.2 },
  link: { color: colors.muted, fontSize: 13 },
  });
