import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import type { Song } from '@music-robot/core';
import { Heart, Shuffle } from 'lucide-react-native';
import { Cover } from '@/components/Cover';
import { SongRow } from '@/components/SongRow';
import { SectionHeader } from '@/components/SectionHeader';
import { ScreenHeader } from '@/components/ScreenHeader';
import { EmptyState, ErrorState, Skeleton } from '@/components/States';
import { useApi, useSession } from '@/lib/session';
import { usePlayer } from '@/lib/player';
import { useQuery } from '@/lib/queries';
import { playlistHref } from '@/lib/nav';
import { radius } from '@/theme';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';
import { formatCount, messageOf } from '@/lib/format';
import { useToast } from '@/components/Toast';

export default function HomeScreen() {
  const api = useApi();
  const { user } = useSession();
  const router = useRouter();
  const player = usePlayer();
  const toast = useToast();
  const { colors, scheme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const light = scheme === 'light';
  const [randomBusy, setRandomBusy] = useState(false);

  // /api/library 按 added_at 倒序，最近添加和右侧统计共用这次请求。
  const songs = useQuery('home-songs', () => api.library.list({ page_size: 48, sort: '-added_at' }));
  const history = useQuery('home-history', () => api.history.list({ limit: 30 }));
  const playlists = useQuery('home-playlists', () => api.playlists.list());
  const favorites = useQuery('home-favorites', () => api.favorites.list());
  const recentAdded = songs.data?.items.slice(0, 6) ?? [];

  // Tab 页不会卸载：每次回到首页都重拉历史 / 歌单，避免播放完还是空模块。
  useFocusEffect(
    useCallback(() => {
      history.reload();
      playlists.reload();
      favorites.reload();
    }, [favorites.reload, history.reload, playlists.reload]),
  );

  // 在首页里直接切歌/点下一首时，历史也要跟着刷新，不能只依赖 focus。
  useEffect(() => {
    if (!player.current) return;
    const timer = setTimeout(() => history.reload(), 900);
    return () => clearTimeout(timer);
  }, [history.reload, player.current?.id]);

  const played = useMemo(() => {
    const seen = new Set<number>();
    const out: Song[] = [];
    for (const entry of history.data?.items ?? []) {
      if (!entry.song || seen.has(entry.song.id)) continue;
      seen.add(entry.song.id);
      out.push(entry.song);
    }
    return out.slice(0, 6);
  }, [history.data]);

  // Library and history are separate requests. Wait for both before leaving the
  // skeleton, otherwise the recent-play section flashes its empty state first.
  const loading =
    (songs.loading && !songs.data) || (history.loading && !history.data);
  const error = songs.error ?? history.error ?? playlists.error;

  useEffect(() => {
    if (error && songs.data) {
      toast(error || '连接不上服务器');
    }
  }, [error, songs.data, toast]);

  function playFrom(list: Song[], id: number) {
    player.playList(list, id);
  }

  async function playRandom() {
    if (randomBusy) return;
    const total = songs.data?.total ?? 0;
    if (total === 0) {
      toast('曲库还是空的');
      return;
    }
    setRandomBusy(true);
    try {
      const pageSize = 30;
      const pages = Math.max(1, Math.ceil(total / pageSize));
      const page = 1 + Math.floor(Math.random() * pages);
      const res = await api.library.list({ page, page_size: pageSize });
      const shuffled = [...res.items].sort(() => Math.random() - 0.5);
      if (shuffled.length === 0) {
        toast('没有取到歌曲');
        return;
      }
      player.playList(shuffled, shuffled[0].id, 'shuffle');
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setRandomBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={false}
            onRefresh={() => {
              songs.reload();
              history.reload();
              playlists.reload();
              favorites.reload();
            }}
            tintColor={colors.muted}
          />
        }
      >
        <ScreenHeader
          title={user?.username ? greeting() + '，' + user.username : greeting()}
          subtitle={
            songs.data
              ? '共 ' + formatCount(songs.data.total) + ' 首歌曲 · 听过 ' + formatCount(history.data?.total ?? 0) + ' 次'
              : '读取中…'
          }
        />

        {error && !songs.data ? <ErrorState message={error} onRetry={songs.reload} /> : null}

        {songs.data && songs.data.total === 0 ? (
          <EmptyState
            title="曲库还是空的"
            hint="还没有导入任何歌曲。去电脑上添加曲库根并扫描一次，这里就会出现。"
            actionLabel="刷新"
            onAction={songs.reload}
          />
        ) : null}

        {loading ? (
          <View style={styles.quickRow}>
            <View style={styles.quickSkeleton} />
            <View style={styles.quickSkeleton} />
          </View>
        ) : songs.data ? (
        <View style={styles.quickRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="随便听听"
            disabled={randomBusy}
            onPress={() => void playRandom()}
            style={({ pressed }) => [
              styles.quickTile,
              light && styles.quickTileLight,
              (pressed || randomBusy) && { opacity: 0.72 },
            ]}
          >
            <LinearGradient
              colors={light ? ['#e9e3d8', '#ded5c7', '#d3c9b9'] : ['#1b2a26', '#111816', '#0b0f0e']}
              style={styles.quickFill}
            >
              <View style={[styles.quickIcon, light && styles.quickIconLight]}>
                <Shuffle size={18} color={light ? '#3b352c' : '#fafafa'} strokeWidth={1.8} />
              </View>
              <View>
                <Text style={[styles.quickTitle, light && styles.quickTitleLight]}>随便听听</Text>
                <Text style={[styles.quickSub, light && styles.quickSubLight]}>随机播放</Text>
              </View>
            </LinearGradient>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="我喜欢的音乐"
            onPress={() => router.push('/collection?tab=favorites')}
            style={({ pressed }) => [styles.quickTile, light && styles.quickTileLight, pressed && { opacity: 0.72 }]}
          >
            <LinearGradient
              colors={light ? ['#e3e7ea', '#d5dce1', '#c8d1d8'] : ['#2a1a20', '#1a1114', '#0d0a0b']}
              style={styles.quickFill}
            >
              <View style={[styles.quickIcon, light && styles.quickIconLight]}>
                <Heart size={18} color={light ? '#2c3740' : '#fafafa'} strokeWidth={1.8} />
              </View>
              <View>
                <Text style={[styles.quickTitle, light && styles.quickTitleLight]}>我喜欢的音乐</Text>
                <Text style={[styles.quickSub, light && styles.quickSubLight]}>
                  {(favorites.data?.total ?? 0) + ' 首收藏'}
                </Text>
              </View>
            </LinearGradient>
          </Pressable>
        </View>
        ) : null}

        {loading ? (
          <HomeSkeleton />
        ) : songs.data ? (
          <>
        <View style={styles.section}>
          <SectionHeader
            title="最近播放"
            action="全部"
            onPress={() => router.push('/collection?tab=history')}
          />
          {played.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hrow}>
              {played.map((song) => (
                <Pressable
                  key={song.id}
                  onPress={() => playFrom(played, song.id)}
                  style={({ pressed }) => [styles.recent, pressed && { opacity: 0.75 }]}
                >
                  <Cover id={song.id} size={132} borderRadius={radius.lg} label={song.album ?? song.title ?? undefined} />
                  <Text style={styles.recentTitle} numberOfLines={1}>
                    {song.title ?? '未知曲目'}
                  </Text>
                  <Text style={styles.recentSub} numberOfLines={1}>
                    {song.artists ?? '未知歌手'}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : (
            <Pressable onPress={() => router.push('/library')} style={styles.emptyRecent}>
              <Text style={styles.emptyRecentText}>还没有播放记录，去曲库点一首</Text>
            </Pressable>
          )}
        </View>

        {recentAdded.length > 0 ? (
          <View style={styles.section}>
            <SectionHeader title="最近添加" action="全部" onPress={() => router.push('/library?tab=songs')} />
            <View>
              {recentAdded.map((song) => (
                <SongRow
                  key={song.id}
                  song={song}
                  onPress={() => playFrom(recentAdded, song.id)}
                />
              ))}
            </View>
          </View>
        ) : null}

        <View style={styles.section}>
          <SectionHeader title="我的歌单" action="全部" onPress={() => router.push('/playlists')} />
          {playlists.data && playlists.data.items.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hrow}>
              {playlists.data.items.slice(0, 4).map((playlist) => (
                <Pressable
                  key={playlist.id}
                  accessibilityRole="button"
                  accessibilityLabel={playlist.name}
                  onPress={() => router.push(playlistHref(playlist.id))}
                  style={({ pressed }) => [styles.playlistCard, pressed && { opacity: 0.75 }]}
                >
                  <Cover id={playlist.id + 20} size={104} borderRadius={radius.md} label={playlist.name} />
                  <Text style={styles.recentTitle} numberOfLines={1}>
                    {playlist.name}
                  </Text>
                  <Text style={styles.recentSub}>歌单</Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : (
            <Pressable onPress={() => router.push('/playlists')} style={styles.emptyRecent}>
              <Text style={styles.emptyRecentText}>还没有歌单，去新建一个</Text>
            </Pressable>
          )}
        </View>

          </>
        ) : null}
        <View style={{ height: 24 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function HomeSkeleton() {
  const styles = useThemedStyles(createStyles);
  return (
    <View>
      <View style={styles.skeletonSection}>
        <View style={styles.skeletonHeading} />
        <View style={styles.skeletonCards}>
          {[0, 1, 2].map((key) => (
            <View key={key} style={styles.recentSkeleton}>
              <View style={styles.recentSkeletonCover} />
              <View style={[styles.skeletonText, { width: '82%' }]} />
              <View style={[styles.skeletonText, { width: '55%', opacity: 0.6 }]} />
            </View>
          ))}
        </View>
      </View>
      <Skeleton rows={4} />
    </View>
  );
}

function greeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 5 || hour >= 23) return '夜深了';
  if (hour < 9) return '早上好';
  if (hour < 11) return '上午好';
  if (hour < 13) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  content: { paddingBottom: 16 },
  quickRow: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 20,
    marginBottom: 30,
  },
  quickTile: {
    flex: 1,
    height: 126,
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  quickFill: { flex: 1, padding: 14, justifyContent: 'space-between' },
  quickSkeleton: { flex: 1, height: 126, borderRadius: 18, backgroundColor: colors.card },
  skeletonSection: { paddingHorizontal: 20, marginBottom: 28 },
  skeletonHeading: { width: 96, height: 20, borderRadius: 6, backgroundColor: colors.card, marginBottom: 14 },
  skeletonCards: { flexDirection: 'row', gap: 12, overflow: 'hidden' },
  recentSkeleton: { width: 132 },
  recentSkeletonCover: { width: 132, height: 132, borderRadius: radius.lg, backgroundColor: colors.card },
  skeletonText: { height: 10, borderRadius: 4, backgroundColor: colors.card, marginTop: 9 },
  quickTileLight: { borderColor: 'rgba(60,60,67,0.10)' },
  quickIconLight: { backgroundColor: 'rgba(255,255,255,0.55)' },
  quickTitleLight: { color: '#242019' },
  quickSubLight: { color: 'rgba(36,32,25,0.55)' },
  quickIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.09)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickTitle: { color: '#fafafa', fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.2 },
  quickSub: { color: 'rgba(255,255,255,0.55)', fontSize: 11, lineHeight: 16, marginTop: 2 },
  section: { marginBottom: 30 },
  hrow: { gap: 12, paddingHorizontal: 20 },
  recent: { width: 132 },
  recentTitle: { color: colors.fg, fontSize: 15, lineHeight: 21, fontWeight: '600', marginTop: 9 },
  recentSub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
  playlistCard: { width: 104 },
  emptyRecent: { paddingHorizontal: 20, paddingVertical: 8 },
  emptyRecentText: { color: colors.muted, fontSize: 13, lineHeight: 20 },
  });
