import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Search as SearchIcon, X } from 'lucide-react-native';
import type { Song } from '@music-robot/core';
import { Cover } from '@/components/Cover';
import { ArtistAvatar } from '@/components/ArtistAvatar';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SongRow } from '@/components/SongRow';
import { EmptyState, ErrorState, Skeleton } from '@/components/States';
import { useApi } from '@/lib/session';
import { usePlayer } from '@/lib/player';
import { useQuery } from '@/lib/queries';
import { getJson, setJson } from '@/lib/storage';
import { albumHref, artistHref } from '@/lib/nav';
import { radius } from '@/theme';
import { useTheme, useThemedStyles, type ThemeColors } from '@/lib/theme-mode';

const RECENT_KEY = 'mr.recentSearches';
export default function SearchScreen() {
  const api = useApi();
  const router = useRouter();
  const player = usePlayer();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [recent, setRecent] = useState<string[]>([]);

  useEffect(() => {
    void getJson<string[]>(RECENT_KEY, []).then(setRecent);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const results = useQuery('search:' + debounced, () => {
    if (debounced.length < 2) return Promise.resolve({ items: [] as Song[], total: 0 });
    return api.search(debounced, { page_size: 50 });
  });
  const artists = useQuery('search-top-artists', () =>
    api.history.stats({ days: 0, top: 3 }),
  );

  const albums = useMemo(() => {
    const seen = new Map<string, { name: string; song: Song }>();
    for (const song of results.data?.items ?? []) {
      if (!song.album || !song.album_id) continue;
      if (!seen.has(song.album)) seen.set(song.album, { name: song.album, song });
    }
    return Array.from(seen.values()).slice(0, 2);
  }, [results.data]);

  const artistsInResult = useMemo(() => {
    const names = new Set<string>();
    for (const song of results.data?.items ?? []) {
      if (song.artists) names.add(song.artists);
    }
    return Array.from(names).slice(0, 3);
  }, [results.data]);

  const remember = useCallback(
    (value: string) => {
      const text = value.trim();
      if (text.length < 1) return;
      const next = [text, ...recent.filter((item) => item !== text)].slice(0, 6);
      setRecent(next);
      void setJson(RECENT_KEY, next);
    },
    [recent],
  );

  function play(song: Song) {
    const list = results.data?.items?.length ? results.data.items : [song];
    player.playList(list, song.id);
  }

  const searching = debounced.length >= 2;
  const list = results.data?.items ?? [];

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="搜索" subtitle="歌曲、专辑、歌手" />
      <View style={styles.head}>
        <View style={styles.searchBox}>
          <SearchIcon size={18} color={colors.muted} strokeWidth={1.8} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="搜索歌曲 / 歌手 / 专辑"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={() => {
              remember(query);
              setDebounced(query.trim());
            }}
            style={styles.input}
          />
          {query ? (
            <Pressable accessibilityLabel="清空搜索" onPress={() => setQuery('')} hitSlop={8}>
              <X size={16} color={colors.muted} strokeWidth={2} />
            </Pressable>
          ) : null}
        </View>
        {query ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setQuery('');
              setDebounced('');
            }}
          >
            <Text style={styles.cancel}>取消</Text>
          </Pressable>
        ) : null}
      </View>

      {!searching ? (
        <ScrollView contentContainerStyle={styles.content}>
          {recent.length ? (
            <>
              <Text style={styles.sectionTitle}>最近搜索</Text>
              <View style={styles.chips}>
                {recent.map((item) => (
                  <Pressable key={item} style={styles.chip} onPress={() => setQuery(item)}>
                    <Text style={styles.chipText}>{item}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          ) : null}
          <Text style={[styles.sectionTitle, { marginTop: 22 }]}>常听歌手</Text>
          {artists.loading ? (
            <Skeleton rows={3} />
          ) : (
            artists.data?.top_artists.map((artist) => (
              <Pressable
                key={artist.name}
                style={styles.artistRow}
                onPress={() => router.push(artistHref(artist.name))}
              >
                <ArtistAvatar name={artist.name} size={44} />
                <View style={styles.grow}>
                  <Text style={styles.rowTitle}>{artist.name}</Text>
                  <Text style={styles.rowSub}>{artist.plays} 次播放</Text>
                </View>
              </Pressable>
            ))
          )}
        </ScrollView>
      ) : results.loading && !results.data ? (
        <Skeleton rows={6} />
      ) : results.error ? (
        <ErrorState message={results.error} onRetry={results.reload} />
      ) : list.length === 0 ? (
        <EmptyState title={'没有找到「' + debounced + '」'} hint="换个关键词，或者确认这首歌已经扫描进库。" />
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.sectionTitle}>歌曲</Text>
          {list.slice(0, 3).map((song) => (
            <SongRow
              key={song.id}
              song={song}
              active={player.current?.id === song.id}
              onPress={() => {
                remember(debounced);
                play(song);
              }}
            />
          ))}
          {albums.length ? (
            <>
              <Text style={[styles.sectionTitle, { marginTop: 16 }]}>相关专辑</Text>
              <View style={styles.albumRow}>
                {albums.map((album) => (
                  <Pressable
                    key={album.name}
                    style={{ width: 160 }}
                    onPress={() => router.push(albumHref(album.song.album_id ?? 0))}
                  >
                    <Cover
                      id={album.song.id}
                      size={160}
                      borderRadius={radius.lg}
                      label={album.name}
                    />
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {album.name}
                    </Text>
                    <Text style={styles.rowSub} numberOfLines={1}>
                      {album.song.artists ?? ''}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </>
          ) : null}
          {artistsInResult.length ? (
            <>
              <Text style={[styles.sectionTitle, { marginTop: 16 }]}>相关歌手</Text>
              {artistsInResult.map((name) => (
                <Pressable
                  key={name}
                  style={styles.artistRow}
                  onPress={() => router.push(artistHref(name))}
                >
                  <Cover id={name.length} size={44} borderRadius={22} label={name} />
                  <Text style={styles.rowTitle}>{name}</Text>
                </Pressable>
              ))}
            </>
          ) : null}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingTop: 0, paddingBottom: 18 },
  searchBox: {
    flex: 1,
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    backgroundColor: colors.secondary,
    borderRadius: 14,
  },
  input: { flex: 1, color: colors.fg, fontSize: 16 },
  cancel: { color: colors.muted, fontSize: 13 },
  content: { paddingHorizontal: 20, paddingBottom: 24 },
  sectionTitle: { color: colors.fg, fontSize: 20, lineHeight: 26, fontWeight: '700', marginBottom: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { height: 32, paddingHorizontal: 12, borderRadius: 999, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  chipText: { color: colors.muted, fontSize: 12 },
  artistRow: { height: 72, flexDirection: 'row', alignItems: 'center', gap: 14 },
  grow: { flex: 1 },
  rowTitle: { color: colors.fg, fontSize: 16, lineHeight: 22, fontWeight: '600', marginTop: 8 },
  rowSub: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
  albumRow: { flexDirection: 'row', gap: 12 },
  });
