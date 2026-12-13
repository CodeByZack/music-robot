import { StyleSheet, Text, View } from 'react-native';
import { Music2, ServerOff } from 'lucide-react-native';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { radius } from '@/theme';
import { Button } from '@/components/Button';

export function EmptyState({
  title,
  hint,
  actionLabel,
  onAction,
}: {
  title: string;
  hint: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.wrap}>
      <View style={styles.glyph}>
        <Music2 size={26} color={colors.muted} strokeWidth={1.8} />
      </View>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.hint}>{hint}</Text>
      {actionLabel && onAction ? (
        <Button label={actionLabel} variant="ghost" onPress={onAction} style={styles.action} />
      ) : null}
    </View>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.wrap}>
      <View style={styles.glyph}>
        <ServerOff size={26} color={colors.muted} strokeWidth={1.8} />
      </View>
      <Text style={styles.title}>连不上服务器</Text>
      <Text style={styles.hint}>{message}</Text>
      {onRetry ? <Button label="重试" variant="ghost" onPress={onRetry} style={styles.action} /> : null}
    </View>
  );
}

export function Skeleton({ rows = 8 }: { rows?: number }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
      {Array.from({ length: rows }).map((_, i) => (
        <View key={i} style={styles.skeletonRow}>
          <View style={styles.skeletonCover} />
          <View style={{ flex: 1, gap: 8 }}>
            <View style={[styles.skeletonLine, { width: '62%' }]} />
            <View style={[styles.skeletonLine, { width: '38%', opacity: 0.6 }]} />
          </View>
        </View>
      ))}
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    wrap: { alignItems: 'center', justifyContent: 'center', paddingVertical: 64, paddingHorizontal: 32 },
    glyph: {
      width: 56,
      height: 56,
      borderRadius: 16,
      backgroundColor: colors.card,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 12,
    },
    title: { color: colors.fg, fontSize: 18, fontWeight: '600', marginBottom: 6 },
    hint: { color: colors.muted, fontSize: 13, lineHeight: 19, textAlign: 'center' },
    action: { marginTop: 16, height: 38 },
    skeletonRow: { height: 64, flexDirection: 'row', alignItems: 'center', gap: 12 },
    skeletonCover: { width: 44, height: 44, borderRadius: radius.sm, backgroundColor: colors.card },
    skeletonLine: { height: 10, borderRadius: 4, backgroundColor: colors.card },
  });
