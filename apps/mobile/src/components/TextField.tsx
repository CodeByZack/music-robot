import { StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { radius } from '@/theme';

export function TextField({
  label,
  error,
  ...props
}: TextInputProps & { label?: string; error?: string | null }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.wrap}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={colors.muted}
        selectionColor={colors.primary}
        style={styles.input}
        {...props}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: { marginTop: 14 },
    label: { color: colors.muted, fontSize: 12, lineHeight: 16, marginBottom: 7 },
    input: {
      height: 48,
      borderRadius: radius.lg,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: 14,
      color: colors.fg,
      fontSize: 16,
    },
    error: { marginTop: 6, color: colors.danger, fontSize: 12, lineHeight: 16 },
  });
