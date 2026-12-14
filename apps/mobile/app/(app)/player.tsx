import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import Slider from '@react-native-community/slider';
import { LinearGradient } from 'expo-linear-gradient';
import {
  AlignJustify,
  ChevronDown,
  Heart,
  ListMusic,
  MoreHorizontal,
  Repeat,
  Repeat1,
  Shuffle,
} from 'lucide-react-native';
import type { PlayMode, Song } from '@music-robot/core';
import { VinylCover } from '@/components/VinylCover';
import { ActionSheet, type ActionItem } from '@/components/ActionSheet';
import { AddToPlaylistSheet } from '@/components/AddToPlaylistSheet';
import { EmptyState } from '@/components/States';
import { PlayGlyph, PauseGlyph, PrevGlyph, NextGlyph } from '@/components/TransportIcons';
import { usePlayer } from '@/lib/player';
import { useApi, useSession } from '@/lib/session';
import { authHeaders, getCachedCoverUri, mediaUrl } from '@/lib/media';
import { useQuery } from '@/lib/queries';
import { useToast } from '@/components/Toast';
import { activeLrcIndex, parseLrc, plainLyrics } from '@/lib/lrc';
import { mmss, messageOf } from '@/lib/format';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

export default function PlayerScreen() {
  const router = useRouter();
  const api = useApi();
  const { serverUrl, token } = useSession();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const player = usePlayer();
  const { colors, scheme } = useTheme();
  const styles = useThemedStyles(createStyles);
  const light = scheme === 'light';
  const song = player.current;
  const stageSize = Math.min(360, width - 32);
  const lyricsTop = Math.max(112, Math.round(height * 0.145));
  const lyricsBottom = Math.max(160, Math.round(height * 0.23));
  const lyricsPadTop = Math.max(40, Math.round(height * 0.055));
  const lyricsPadBottom = Math.max(180, Math.round(height * 0.23));
  const lyricsViewport = Math.max(120, height - lyricsTop - lyricsBottom - insets.top - insets.bottom);

  function closePlayer() {
    if (router.canGoBack()) {
      router.back();
    } else {
      // 深链/通知直接打开时没有返回栈，兜底回 tabs。
      router.replace('/(app)/(tabs)');
    }
  }

  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [addSong, setAddSong] = useState<Song | null>(null);
  const [dragMs, setDragMs] = useState<number | null>(null);
  const coverOpacity = useRef(new Animated.Value(1)).current;
  const lyricsOpacity = useRef(new Animated.Value(0)).current;
  const lyricRef = useRef<any>(null);
  const lyricTouch = useRef({ x: 0, y: 0 });
  const lyricDidScroll = useRef(false);

  const detail = useQuery('player-song:' + (song?.id ?? 0), () =>
    song ? api.library.song(song.id) : Promise.resolve(null),
  );
  const firstPlayerFocus = useRef(true);
  // Revalidate lyrics/song detail when the player returns to focus, when the
  // app comes back from background, or when lyrics are opened. The stale
  // detail stays visible until the fresh response arrives (SWR).
  useFocusEffect(
    useCallback(() => {
      if (firstPlayerFocus.current) {
        firstPlayerFocus.current = false;
        return;
      }
      detail.reload();
    }, [detail.reload]),
  );
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') detail.reload();
    });
    return () => sub.remove();
  }, [detail.reload]);
  useEffect(() => {
    if (lyricsOpen) detail.reload();
  }, [detail.reload, lyricsOpen]);

  const favorites = useQuery('player-favorites', () => api.favorites.list());
  const favorite = !!song && !!favorites.data?.items.some((item) => item.id === song.id);

  // 后端很多歌只有 `lyrics`（内容是 LRC 文本），`timed_lyrics` 为空。
  // 两种字段都尝试解析；再退到纯文本，避免把 [00:14.71] 原样显示出来。
  const timed = useMemo(() => {
    const parsed =
      parseLrc(detail.data?.song.timed_lyrics) ?? parseLrc(detail.data?.song.lyrics);
    if (!parsed) return null;
    // 很多 LRC 开头是作词/作曲/编曲等制作名单，带时间轴会占满前几屏。过滤掉；
    // 如果整首只剩制作名单，就保留原样。
    const title = song?.title?.trim();
    const cleaned = parsed.filter((line, index) => {
      // 第一行常是「曲名 - 歌手 (英文名)」的标题行，不是歌词。
      if (
        index === 0 &&
        title &&
        line.text.includes(title) &&
        /[-–—]/.test(line.text)
      ) {
        return false;
      }
      return !/^(词|曲|作词|作曲|编曲|制作人|监制|出品|录音|混音|母带|和声|统筹|发行|原唱|演唱|吉他|贝斯|鼓|弦乐|OP|SP)\s*[:：]/.test(
        line.text,
      );
    });
    return cleaned.length > 0 ? cleaned : parsed;
  }, [detail.data, song?.title]);
  const plain = useMemo(
    () => (timed ? [] : plainLyrics(detail.data?.song.lyrics)),
    [timed, detail.data],
  );
  const activeIndex = timed ? activeLrcIndex(timed, player.positionMs) : -1;

  useEffect(() => {
    if (!lyricsOpen || !timed || activeIndex < 0) return;
    lyricRef.current?.scrollTo({ y: Math.max(0, activeIndex * 44 - lyricsViewport / 2 + 16), animated: true });
  }, [activeIndex, lyricsOpen, lyricsViewport, timed]);

  function onLyricsTouchStart(event: any) {
    const { pageX, pageY } = event.nativeEvent;
    lyricTouch.current = { x: pageX, y: pageY };
    lyricDidScroll.current = false;
  }

  function onLyricsTouchEnd(event: any) {
    if (lyricDidScroll.current) return;
    const { pageX, pageY } = event.nativeEvent;
    if (Math.abs(pageX - lyricTouch.current.x) > 12 || Math.abs(pageY - lyricTouch.current.y) > 12) {
      return;
    }
    toggleLyrics();
  }

  function toggleLyrics() {
    const next = !lyricsOpen;
    if (next && !timed && plain.length === 0 && !detail.loading) {
      toast('这首歌没有歌词');
      return;
    }
    setLyricsOpen(next);
    Animated.parallel([
      Animated.timing(coverOpacity, { toValue: next ? 0 : 1, duration: 180, useNativeDriver: true }),
      Animated.timing(lyricsOpacity, { toValue: next ? 1 : 0, duration: 180, useNativeDriver: true }),
    ]).start();
  }

  async function toggleFavorite() {
    if (!song) return;
    try {
      if (favorite) {
        await api.favorites.remove(song.id);
        toast('已取消收藏');
      } else {
        await api.favorites.add(song.id);
        toast('已收藏');
      }
      favorites.reload();
    } catch (e) {
      toast(messageOf(e));
    }
  }

  const cachedBackdrop = song ? getCachedCoverUri(song.id) : null;
  const backdropUri = cachedBackdrop
    ?? (serverUrl && song ? mediaUrl(serverUrl, '/api/songs/' + song.id + '/cover') : null);
  const backdropHeaders = cachedBackdrop ? undefined : authHeaders(token);

  const duration = player.durationMs || song?.duration_ms || 0;
  const position = dragMs ?? player.positionMs;
  const mode = player.mode;

  function cycleMode() {
    const next: Record<PlayMode, PlayMode> = {
      order: 'shuffle',
      shuffle: 'repeat-all',
      'repeat-all': 'repeat-one',
      'repeat-one': 'order',
    };
    player.setMode(next[mode]);
  }

  const actionItems: ActionItem[] = song
    ? [
        {
          label: '下一首播放',
          icon: <ListMusic size={20} color={colors.muted} strokeWidth={1.8} />,
          onPress: () => {
            player.playNext(song);
            toast('已插到下一首');
          },
        },
        {
          label: favorite ? '取消收藏' : '收藏',
          icon: <Heart size={20} color={favorite ? colors.primary : colors.muted} strokeWidth={1.8} fill={favorite ? colors.primary : 'none'} />,
          onPress: () => void toggleFavorite(),
        },
        {
          label: '添加到歌单',
          icon: <ListMusic size={20} color={colors.muted} strokeWidth={1.8} />,
          onPress: () => setAddSong(song),
        },
      ]
    : [];

  if (!song) {
    return (
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <Pressable onPress={closePlayer} style={styles.topButton} accessibilityLabel="返回">
          <ChevronDown size={24} color={colors.fg} strokeWidth={1.8} />
        </Pressable>
        <EmptyState title="还没有播放" hint="去曲库点一首歌。" actionLabel="去曲库" onAction={() => router.push('/library')} />
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.root}>
      {backdropUri ? (
        <Image
          source={backdropHeaders ? { uri: backdropUri, headers: backdropHeaders } : { uri: backdropUri }}
          style={[styles.backdrop, light && { opacity: 0.82 }]}
          blurRadius={64}
          resizeMode="cover"
        />
      ) : null}
      <View style={styles.backdropDim} />
      <LinearGradient colors={['transparent', colors.playerBg]} style={styles.backdropFade} pointerEvents="none" />

      <SafeAreaView style={[styles.safe, { paddingBottom: insets.bottom }]} edges={['top']}>
        <View style={styles.player}>
        <View style={styles.top}>
          <Pressable onPress={closePlayer} style={styles.topButton} accessibilityLabel="收起播放页">
            <ChevronDown size={24} color={colors.fg} strokeWidth={1.8} />
          </Pressable>
          <Text style={styles.cap}>正在播放</Text>
          <Pressable onPress={() => setActionsOpen(true)} style={styles.topButton} accessibilityLabel="更多操作">
            <MoreHorizontal size={22} color={colors.fg} strokeWidth={1.8} />
          </Pressable>
        </View>

        <View style={styles.main}>
        <View
          style={[styles.stage, { width: stageSize, height: stageSize }]}
        >
          <Animated.View style={[styles.layer, { opacity: coverOpacity }]} pointerEvents={lyricsOpen ? 'none' : 'auto'}>
            <Pressable onPress={toggleLyrics} accessibilityRole="button" accessibilityLabel="展开歌词" style={{ flex: 1 }}>
              <VinylCover songId={song.id} size={stageSize} playing={player.playing} />
            </Pressable>
          </Animated.View>


        </View>
        </View>

        <View style={[styles.meta, lyricsOpen && styles.metaHidden]} pointerEvents="none">
          <Text style={styles.title} numberOfLines={1}>
            {song.title ?? '未知曲目'}
          </Text>
          <Text style={styles.metaText} numberOfLines={1}>
            {song.artists ?? '未知歌手'}
          </Text>
          <Text style={styles.metaText} numberOfLines={1}>
            {song.album ?? '未知专辑'}
          </Text>
          <Text style={styles.quality} numberOfLines={1}>
            {(song.format ? song.format.toUpperCase() : '音频') +
              (song.bitrate_bps ? ' ' + Math.round(song.bitrate_bps / 1000) : '')}
          </Text>
        </View>

        <View style={styles.dock}>
          <View style={styles.progress}>
            <Slider
              style={styles.slider}
              minimumValue={0}
              maximumValue={Math.max(duration / 1000, 1)}
              value={position / 1000}
              minimumTrackTintColor={light ? '#1b1712' : '#fafafa'}
              maximumTrackTintColor={light ? 'rgba(0,0,0,0.16)' : 'rgba(255,255,255,0.18)'}
              thumbImage={
                light
                  ? require('../../assets/slider-thumb-dark.png')
                  : require('../../assets/slider-thumb.png')
              }
              onValueChange={(value) => setDragMs(value * 1000)}
              onSlidingComplete={(value) => {
                player.seek(value * 1000);
                setDragMs(null);
              }}
            />
            <View style={styles.times}>
              <Text style={styles.time}>{mmss(position)}</Text>
              <Text style={styles.time}>{mmss(duration)}</Text>
            </View>
          </View>

          <View style={styles.controls}>
            <Pressable onPress={cycleMode} style={styles.ctrlButton} accessibilityLabel="播放模式">
              {mode === 'order' ? <AlignJustify size={20} color={colors.muted} strokeWidth={1.7} /> : null}
              {mode === 'shuffle' ? <Shuffle size={20} color={colors.fg} strokeWidth={1.7} /> : null}
              {mode === 'repeat-all' ? <Repeat size={20} color={colors.fg} strokeWidth={1.7} /> : null}
              {mode === 'repeat-one' ? <Repeat1 size={20} color={colors.fg} strokeWidth={1.7} /> : null}
            </Pressable>
            <Pressable onPress={player.prev} style={styles.ctrlButton} accessibilityLabel="上一首">
              <PrevGlyph size={27} color={colors.fg} />
            </Pressable>
            <Pressable onPress={player.toggle} style={styles.play} accessibilityLabel={player.playing ? '暂停' : '播放'}>
              {player.playing ? <PauseGlyph size={27} color={colors.primaryFg} /> : <PlayGlyph size={27} color={colors.primaryFg} />}
            </Pressable>
            <Pressable onPress={player.next} style={styles.ctrlButton} accessibilityLabel="下一首">
              <NextGlyph size={27} color={colors.fg} />
            </Pressable>
            <Pressable onPress={() => router.push('/queue')} style={styles.ctrlButton} accessibilityLabel="播放队列">
              <ListMusic size={20} color={colors.muted} strokeWidth={1.7} />
            </Pressable>
          </View>
        </View>
      </View>

          <Animated.View
            style={[styles.lyricsOverlay, { top: lyricsTop, bottom: lyricsBottom, opacity: lyricsOpacity }]}
            pointerEvents={lyricsOpen ? 'auto' : 'none'}
          >
            <Animated.View pointerEvents="none" style={[styles.lyricsShade, { opacity: lyricsOpacity }]}>
              <LinearGradient
                colors={light
                ? ['rgba(255,255,255,0.02)', 'rgba(255,255,255,0.62)', 'rgba(255,255,255,0.62)', 'rgba(255,255,255,0.02)']
                : ['rgba(6,6,6,0.02)', 'rgba(6,6,6,0.58)', 'rgba(6,6,6,0.58)', 'rgba(6,6,6,0.02)']}
                locations={[0, 0.18, 0.82, 1]}
                style={styles.lyricsShadeFill}
              />
            </Animated.View>
            {timed || plain.length ? (
              <ScrollView
                ref={lyricRef}
                showsVerticalScrollIndicator={false}
                style={styles.lyricsScroll}
                contentContainerStyle={[
                  styles.lyricsContent,
                  { paddingTop: lyricsPadTop, paddingBottom: lyricsPadBottom },
                ]}
                onTouchStart={onLyricsTouchStart}
                onTouchEnd={onLyricsTouchEnd}
                onScrollBeginDrag={() => {
                  lyricDidScroll.current = true;
                }}
              >
                {timed
                  ? timed.map((line, index) => {
                      const focus = activeIndex >= 0 ? activeIndex : 0;
                      const distance = Math.abs(index - focus);
                      const active = index === focus && activeIndex >= 0;
                      return (
                        <Text
                          key={index}
                          style={
                            active
                              ? [styles.lyricLine, styles.lyricActive]
                              : [
                                  styles.lyricLine,
                                  {
                                    opacity: Math.max(0.34, 0.82 - distance * 0.07),
                                    transform: [{ scale: Math.max(0.86, 0.99 - distance * 0.018) }],
                                  },
                                ]
                          }
                        >
                          {line.text}
                        </Text>
                      );
                    })
                  : plain.map((line, index) => (
                      <Text
                        key={index}
                        style={[
                          styles.lyricLine,
                          {
                            opacity: Math.max(0.36, 0.8 - Math.abs(index - plain.length / 2) * 0.035),
                          },
                        ]}
                      >
                        {line}
                      </Text>
                    ))}
              </ScrollView>
            ) : (
              <View style={styles.lyricsEmpty}>
                <Text style={styles.lyricsEmptyText}>{detail.loading ? '歌词加载中…' : '暂无歌词'}</Text>
              </View>
            )}
          </Animated.View>

      <ActionSheet
        visible={actionsOpen}
        title={song.title ?? undefined}
        subtitle={song.artists ?? undefined}
        items={actionItems}
        onClose={() => setActionsOpen(false)}
      />
        {addSong ? <AddToPlaylistSheet song={addSong} onClose={() => setAddSong(null)} /> : null}
      </SafeAreaView>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.playerBg },
    safe: { flex: 1 },
    backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0.9 },
    backdropDim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.playerDim },
    backdropFade: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 360 },
    player: { flex: 1, paddingHorizontal: 20, paddingBottom: 20 },
    top: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', zIndex: 10 },
    topButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    cap: { color: colors.muted, fontSize: 14, letterSpacing: 1.2 },
    main: { flex: 1, justifyContent: 'center' },
    stage: { alignSelf: 'center', overflow: 'visible' },
    // 歌词不套圆角框，直接铺在模糊背景上；只有封面态才裁圆角。
    stageLyrics: { borderRadius: 0, overflow: 'visible', backgroundColor: 'transparent' },
    stageLyricsFull: { flex: 1, alignSelf: 'stretch', marginHorizontal: -20 },
    lyricsContent: { paddingTop: 64, paddingBottom: 200, paddingHorizontal: 26, alignItems: 'center' },
    layer: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'transparent' },
    lyricsOverlay: { position: 'absolute', left: 0, right: 0, top: 72, bottom: 150, paddingHorizontal: 20, zIndex: 4 },
    lyricsShade: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
    lyricsShadeFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
    lyricsScroll: { flex: 1, backgroundColor: 'transparent' },
    lyricLine: {
      color: colors.fg,
      fontSize: 16,
      lineHeight: 28,
      marginBottom: 14,
      textAlign: 'center',
      textShadowColor: colors.textShadow,
      textShadowOffset: { width: 0, height: 1 },
      textShadowRadius: 7,
    },
    lyricActive: {
      color: colors.fg,
      fontSize: 22,
      lineHeight: 34,
      fontWeight: '700',
      marginBottom: 16,
      textShadowColor: colors.textShadow,
      textShadowOffset: { width: 0, height: 1 },
      textShadowRadius: 10,
    },
    lyricsEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    lyricsEmptyText: { color: colors.muted, fontSize: 13 },
    meta: { paddingTop: 14, paddingHorizontal: 2, flexDirection: 'row', alignItems: 'baseline', gap: 8 },
    metaHidden: { opacity: 0 },
    title: { color: colors.fg, fontSize: 22, lineHeight: 28, fontWeight: '700', flexShrink: 1, maxWidth: '44%' },
    metaText: {
      color: colors.muted,
      fontSize: 14,
      lineHeight: 20,
      flexShrink: 1,
      maxWidth: '21%',
    },
    quality: {
      color: colors.muted,
      fontSize: 11,
      lineHeight: 18,
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
      marginLeft: 'auto',
    },
    // 不要再用一个大圆角盒子把进度条和五个按钮包起来：
    // 让控制区直接落在模糊背景上，只靠间距和字体层级分组。
    dock: {
      marginTop: 4,
      paddingHorizontal: 0,
      paddingTop: 0,
      paddingBottom: 0,
    },
    progress: { marginTop: 0 },
    slider: { height: 24, marginHorizontal: -8 },
    times: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
    time: { color: colors.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
    controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4, marginTop: 2 },
    ctrlButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    play: { width: 64, height: 64, borderRadius: 999, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  });
