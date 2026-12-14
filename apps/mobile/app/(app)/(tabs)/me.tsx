import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { Directory, File, Paths } from 'expo-file-system';
import { ChevronRight, Info, ListMusic, LogOut, Monitor, Moon, Server, Sun, Trash2 } from 'lucide-react-native';
import { useSession } from '@/lib/session';
import { APP_VERSION } from '@/config';
import { useToast } from '@/components/Toast';
import { clearAudioCache, getAudioCacheSize, listCachedAudio } from '@/lib/audio-cache';
import { clearQueryCache, getQueryCacheBytes } from '@/lib/query-cache';
import { bumpCoverCacheVersion } from '@/lib/media';
import { radius } from '@/theme';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export default function MeScreen() {
  const router = useRouter();
  const toast = useToast();
  const { user, serverUrl, logout } = useSession();
  const { colors, mode, setMode } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [cacheBytes, setCacheBytes] = useState(0);
  const [cachedCount, setCachedCount] = useState(0);

  const refreshCacheSize = useCallback(async () => {
    let coversBytes = 0;
    try {
      const covers = new Directory(Paths.cache, 'covers');
      if (covers.exists) {
        coversBytes = covers.list().reduce(
          (sum, item) => sum + (item instanceof File ? item.size ?? 0 : 0),
          0,
        );
      }
    } catch {
      coversBytes = 0;
    }
    const audioFiles = await listCachedAudio();
    setCachedCount(audioFiles.length);
    setCacheBytes((await getAudioCacheSize()) + coversBytes + getQueryCacheBytes());
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refreshCacheSize();
    }, [refreshCacheSize]),
  );

  useEffect(() => {
    void refreshCacheSize();
  }, [refreshCacheSize]);

  async function clearCache() {
    try {
      const covers = new Directory(Paths.cache, 'covers');
      if (covers.exists) covers.delete();
      await clearAudioCache();
      clearQueryCache();
      bumpCoverCacheVersion();
      setCacheBytes(0);
      toast('缓存已清理');
    } catch {
      toast('清理失败，稍后再试');
    }
  }

  function confirmClear() {
    Alert.alert('清理缓存', '封面和已下载的歌曲会被清掉，下次打开重新加载。', [
      { text: '取消', style: 'cancel' },
      { text: '清理', onPress: () => void clearCache() },
    ]);
  }

  function confirmLogout() {
    Alert.alert('退出登录', '退出后需要重新输入密码。', [
      { text: '取消', style: 'cancel' },
      {
        text: '退出',
        style: 'destructive',
        onPress: () => {
          void logout().then(() => router.replace('/connect'));
        },
      },
    ]);
  }

  function confirmSwitchServer() {
    Alert.alert('切换服务器', '会退出当前账号，回到连接页重新填地址。', [
      { text: '取消', style: 'cancel' },
      {
        text: '切换',
        onPress: () => {
          void logout().then(() => router.replace('/connect'));
        },
      },
    ]);
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>我的</Text>

        <View style={styles.profile}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{(user?.username ?? '?').slice(0, 1).toUpperCase()}</Text>
          </View>
          <View style={styles.grow}>
            <Text style={styles.name}>{user?.username ?? '未登录'}</Text>
            <Text style={styles.sub}>{user?.role === 'admin' ? '管理员' : '普通用户'} · 已连接</Text>
          </View>
          <View style={styles.chip}>
            <Text style={styles.chipText}>已连接</Text>
          </View>
        </View>

        <View style={styles.group}>
          <View style={styles.themeHeader}>
            <Text style={styles.rowTitle}>外观</Text>
            <Text style={styles.rowSub}>{mode === 'system' ? '跟随系统' : mode === 'light' ? '浅色' : '深色'}</Text>
          </View>
          <View style={styles.themeOptions}>
            <ThemeOption
              icon={<Monitor size={16} color={mode === 'system' ? colors.primaryFg : colors.muted} strokeWidth={1.8} />}
              label="系统"
              active={mode === 'system'}
              onPress={() => setMode('system')}
            />
            <ThemeOption
              icon={<Sun size={16} color={mode === 'light' ? colors.primaryFg : colors.muted} strokeWidth={1.8} />}
              label="浅色"
              active={mode === 'light'}
              onPress={() => setMode('light')}
            />
            <ThemeOption
              icon={<Moon size={16} color={mode === 'dark' ? colors.primaryFg : colors.muted} strokeWidth={1.8} />}
              label="深色"
              active={mode === 'dark'}
              onPress={() => setMode('dark')}
            />
          </View>
        </View>

        <View style={styles.group}>
          <InfoRow
            icon={<Server size={20} color={colors.muted} strokeWidth={1.8} />}
            title="服务器"
            sub={serverUrl ?? '—'}
            right="切换"
            onPress={confirmSwitchServer}
          />
          <InfoRow
            icon={<Trash2 size={20} color={colors.muted} strokeWidth={1.8} />}
            title="缓存"
            sub={cacheBytes > 0 ? '封面、音频与歌词 · ' + formatBytes(cacheBytes) : '封面、音频与歌词'}
            right="清理"
            onPress={confirmClear}
          />
          <InfoRow
            icon={<ListMusic size={20} color={colors.muted} strokeWidth={1.8} />}
            title="已缓存歌曲"
            sub={cachedCount > 0 ? cachedCount + ' 首 · 点击查看' : '还没有缓存歌曲'}
            right="查看"
            onPress={() => router.push('/cache' as never)}
          />
          <InfoRow
            icon={<Info size={20} color={colors.muted} strokeWidth={1.8} />}
            title="关于"
            sub={'music-robot ' + APP_VERSION + ' · 开源许可'}
            chevron
          />
        </View>

        <View style={styles.group}>
          <Pressable
            accessibilityRole="button"
            onPress={confirmLogout}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.secondary }]}
          >
            <LogOut size={20} color={colors.danger} strokeWidth={1.8} />
            <Text style={[styles.rowTitle, { color: colors.danger, flex: 1 }]}>退出登录</Text>
          </Pressable>
        </View>

        <View style={{ height: 24 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function ThemeOption({
  icon,
  label,
  active,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.themeOption, active && styles.themeOptionOn]}
    >
      {icon}
      <Text style={[styles.themeOptionLabel, active && styles.themeOptionLabelOn]}>{label}</Text>
    </Pressable>
  );
}

function InfoRow({
  icon,
  title,
  sub,
  right,
  chevron,
  onPress,
}: {
  icon: React.ReactNode;
  title: string;
  sub: string;
  right?: string;
  chevron?: boolean;
  onPress?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.secondary }]}
    >
      {icon}
      <View style={styles.grow}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowSub} numberOfLines={1}>
          {sub}
        </Text>
      </View>
      {right ? <Text style={styles.link}>{right}</Text> : null}
      {chevron ? <ChevronRight size={16} color={colors.muted} strokeWidth={1.8} /> : null}
    </Pressable>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1) + ' MB';
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: 20, paddingBottom: 24 },
  title: {
    color: colors.fg,
    fontSize: 30,
    lineHeight: 36,
    fontWeight: '700',
    letterSpacing: -0.6,
    paddingTop: 8,
    paddingBottom: 22,
  },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingBottom: 26 },
  avatar: { width: 72, height: 72, borderRadius: 999, backgroundColor: colors.secondary, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.fg, fontSize: 28, fontWeight: '600' },
  grow: { flex: 1, minWidth: 0 },
  name: { color: colors.fg, fontSize: 22, lineHeight: 28, fontWeight: '700' },
  sub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 3 },
  chip: { height: 28, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  chipText: { color: colors.muted, fontSize: 12 },
  group: { backgroundColor: colors.card, borderRadius: 18, overflow: 'hidden', marginBottom: 18 },
  row: { minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 10 },
  rowTitle: { color: colors.fg, fontSize: 15, lineHeight: 21, fontWeight: '500' },
  rowSub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
  link: { color: colors.muted, fontSize: 13 },
  themeHeader: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 },
  themeOptions: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 14 },
  themeOption: { flex: 1, height: 38, borderRadius: 999, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  themeOptionOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  themeOptionLabel: { color: colors.muted, fontSize: 13, fontWeight: '500' },
  themeOptionLabelOn: { color: colors.primaryFg, fontWeight: '600' },
  });
