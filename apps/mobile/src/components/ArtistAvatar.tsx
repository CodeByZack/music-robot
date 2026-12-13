import { StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { coverPalette } from '@/theme';

/** 后端 top_artists 没有 cover_song_id，先用稳定文字头像兜底。 */
export function ArtistAvatar({ name, size = 44 }: { name: string; size?: number }) {
  const seed = name.split('').reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
  const [from, to] = coverPalette(seed);
  const initial = name.trim().charAt(0) || '♪';

  return (
    <View style={[styles.wrap, { width: size, height: size, borderRadius: size / 2 }]}>
      <LinearGradient
        colors={[from, to]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <Text style={[styles.initial, { fontSize: size * 0.42 }]}>{initial}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  initial: { color: 'rgba(255,255,255,0.92)', fontWeight: '700' },
});
