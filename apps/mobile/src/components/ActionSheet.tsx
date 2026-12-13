import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ReactNode } from 'react';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { radius } from '@/theme';

export interface ActionItem {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  onPress: () => void;
}

export function ActionSheet({
  visible,
  title,
  subtitle,
  items,
  onClose,
}: {
  visible: boolean;
  title?: string;
  subtitle?: string;
  items: ActionItem[];
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} />
      <View style={[styles.sheet, { paddingBottom: insets.bottom + 8 }]}>
        <View style={styles.handle} />
        {title ? (
          <View style={styles.head}>
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            {subtitle ? (
              <Text style={styles.sub} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </View>
        ) : null}
        {items.map((item) => (
          <Pressable
            key={item.label}
            accessibilityRole="button"
            onPress={() => {
              onClose();
              item.onPress();
            }}
            style={({ pressed }) => [styles.item, pressed && { backgroundColor: colors.secondary }]}
          >
            {item.icon}
            <Text style={[styles.label, item.danger && { color: colors.danger }]}>{item.label}</Text>
          </Pressable>
        ))}
      </View>
    </Modal>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.58)' },
    sheet: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: colors.card,
      borderTopLeftRadius: radius.sheet,
      borderTopRightRadius: radius.sheet,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      paddingHorizontal: 0,
    },
    handle: { alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: colors.input, marginTop: 8, marginBottom: 4 },
    head: { paddingHorizontal: 20, paddingVertical: 10 },
    title: { color: colors.fg, fontSize: 15, fontWeight: '600' },
    sub: { color: colors.muted, fontSize: 12, marginTop: 3 },
    item: { height: 56, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20 },
    label: { color: colors.fg, fontSize: 15 },
  });
