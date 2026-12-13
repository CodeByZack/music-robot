import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Heart, Plus } from 'lucide-react-native';
import { DetailScreen } from '@/components/DetailScreen';
import { PlaylistRow } from '@/components/RowItems';
import { Button } from '@/components/Button';
import { EmptyState, ErrorState, Skeleton } from '@/components/States';
import { useApi } from '@/lib/session';
import { useQuery } from '@/lib/queries';
import { useToast } from '@/components/Toast';
import { playlistHref } from '@/lib/nav';
import { radius } from '@/theme';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export default function PlaylistsScreen() {
  const api = useApi();
  const router = useRouter();
  const toast = useToast();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const { data, loading, error, reload } = useQuery('playlists', () => api.playlists.list());

  async function create() {
    const value = name.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      await api.playlists.create(value);
      toast('歌单已创建');
      setName('');
      setCreating(false);
      reload();
    } catch {
      toast('建歌单失败，稍后再试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <DetailScreen
      title="我的歌单"
      large
      right={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="新建歌单"
          hitSlop={8}
          onPress={() => setCreating(true)}
          style={styles.add}
        >
          <Plus size={22} color={colors.fg} strokeWidth={1.8} />
        </Pressable>
      }
    >
      {loading && !data ? <Skeleton rows={5} /> : error ? <ErrorState message={error} onRetry={reload} /> : (
        <ScrollView contentContainerStyle={styles.content}>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/collection?tab=favorites')}
            style={({ pressed }) => [styles.fav, pressed && { backgroundColor: colors.secondary }]}
          >
            <View style={styles.favCover}>
              <Heart size={22} color={colors.fg} strokeWidth={1.8} />
            </View>
            <View style={styles.grow}>
              <Text style={styles.title}>我喜欢的音乐</Text>
              <Text style={styles.sub}>收藏</Text>
            </View>
          </Pressable>

          {data?.items.length ? (
            data.items.map((playlist) => (
              <PlaylistRow
                key={playlist.id}
                playlist={playlist}
                onPress={() => router.push(playlistHref(playlist.id))}
              />
            ))
          ) : (
            <EmptyState
              title="还没有歌单"
              hint="点右上角的 + 建一个，之后可以把喜欢的歌加进去。"
              actionLabel="新建歌单"
              onAction={() => setCreating(true)}
            />
          )}
        </ScrollView>
      )}

      <Modal visible={creating} transparent animationType="fade" onRequestClose={() => setCreating(false)}>
        <Pressable style={styles.backdrop} onPress={() => setCreating(false)} />
        <View style={styles.dialog}>
          <Text style={styles.dialogTitle}>新建歌单</Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="歌单名字"
            placeholderTextColor={colors.muted}
            autoFocus
            style={styles.input}
            onSubmitEditing={create}
          />
          <View style={styles.dialogActions}>
            <Button label="取消" variant="ghost" onPress={() => setCreating(false)} style={styles.dialogBtn} />
            <Button label="创建" onPress={create} disabled={!name.trim() || busy} style={styles.dialogBtn} />
          </View>
        </View>
      </Modal>
    </DetailScreen>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  content: { paddingTop: 0, paddingBottom: 24 },
  add: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  fav: { height: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  favCover: { width: 52, height: 52, borderRadius: radius.md, backgroundColor: colors.secondary, alignItems: 'center', justifyContent: 'center' },
  grow: { flex: 1 },
  title: { color: colors.fg, fontSize: 14, lineHeight: 20, fontWeight: '500' },
  sub: { color: colors.muted, fontSize: 12, lineHeight: 16, marginTop: 2 },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.58)' },
  dialog: { position: 'absolute', left: 24, right: 24, top: '36%', backgroundColor: colors.card, borderRadius: radius.xl, padding: 20, borderWidth: 1, borderColor: colors.border },
  dialogTitle: { color: colors.fg, fontSize: 17, fontWeight: '600', marginBottom: 14 },
  input: { height: 46, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg, paddingHorizontal: 12, color: colors.fg, fontSize: 16 },
  dialogActions: { flexDirection: 'row', gap: 10, marginTop: 16 },
  dialogBtn: { flex: 1 },
});
