import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { Redirect } from 'expo-router';
import { useSession } from '@/lib/session';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export default function Index() {
  const { ready, token } = useSession();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  if (!ready) {
    return (
      <View style={styles.fill}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  return <Redirect href={token ? '/(app)/(tabs)' : '/connect'} />;
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    fill: { flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' },
  });
