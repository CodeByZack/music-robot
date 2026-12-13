import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  createAudioPlaylist,
  setAudioModeAsync,
  type AudioPlaylist,
  type AudioPlaylistStatus,
} from 'expo-audio';
import {
  createQueue,
  currentId,
  isFinished,
  jumpTo,
  next as nextQueue,
  prev as prevQueue,
  playNext as playNextQueue,
  setMode as setModeQueue,
  type PlayMode,
  type QueueState,
  type Song,
} from '@music-robot/core';
import { useSession } from '@/lib/session';
import { authHeaders, cacheCover, mediaUrl } from '@/lib/media';
import { getJson, removeKey, setJson } from '@/lib/storage';
import { ensureAudioCached, getCachedAudioUri } from '@/lib/audio-cache';
import { messageOf } from '@/lib/format';

const QUEUE_KEY = 'mr.queue';

interface QueueSnapshot {
  queue: QueueState;
  songs: Song[];
  positionMs: number;
}

interface PlayerValue {
  queue: QueueState | null;
  songs: Record<number, Song>;
  current: Song | null;
  playing: boolean;
  buffering: boolean;
  positionMs: number;
  durationMs: number;
  mode: PlayMode;
  error: string | null;
  playList: (songs: Song[], startId?: number, mode?: PlayMode) => void;
  playSong: (song: Song) => void;
  toggle: () => void;
  next: () => void;
  prev: () => void;
  seek: (ms: number) => void;
  setMode: (mode: PlayMode) => void;
  jumpTo: (id: number) => void;
  playNext: (song: Song) => void;
  clear: () => void;
}

/**
 * destroy() 只从原生 registry 移除，不会停 AVPlayer。
 * 重建队列 / 清空队列 / 卸载前必须先 pause，否则旧歌会和新的同时出声。
 */
function stopPlaylist(playlist: AudioPlaylist | null): void {
  if (!playlist) return;
  try {
    playlist.pause();
  } catch {
    /* 已释放 */
  }
  try {
    playlist.destroy();
  } catch {
    /* 已释放 */
  }
}

const PlayerContext = createContext<PlayerValue | null>(null);

function loopOf(mode: PlayMode): 'none' | 'single' | 'all' {
  if (mode === 'repeat-one') return 'single';
  if (mode === 'repeat-all') return 'all';
  return 'none';
}

function metadataOf(song: Song, artworkUrl?: string) {
  return {
    title: song.title ?? '未知曲目',
    artist: song.artists ?? '未知歌手',
    albumTitle: song.album ?? undefined,
    artworkUrl: artworkUrl ?? undefined,
  };
}

/**
 * 播放器：expo-audio 的 AudioPlaylist 作为原生队列，core 的 QueueState 作为唯一真源。
 *
 * playlist 的顺序 = state.order 映射出来的曲目顺序，index 与 cursor 一一对应；
 * 锁屏 / 后台的上一首、下一首由原生 playlist 处理，trackChanged 再同步回 core cursor。
 */
export function PlayerProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const apiRef = useRef(session.api);
  apiRef.current = session.api;
  const tokenRef = useRef(session.token);
  tokenRef.current = session.token;
  const serverRef = useRef(session.serverUrl);
  serverRef.current = session.serverUrl;

  const [queue, setQueue] = useState<QueueState | null>(null);
  const [songs, setSongs] = useState<Record<number, Song>>({});
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const queueRef = useRef<QueueState | null>(null);
  const songsRef = useRef<Record<number, Song>>({});
  const playlistRef = useRef<AudioPlaylist | null>(null);
  const listenedRef = useRef<{ id: number | null; ms: number }>({ id: null, ms: 0 });
  const lastPositionRef = useRef(0);
  const positionRef = useRef(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredRef = useRef(false);

  const setQueueState = useCallback((next: QueueState | null) => {
    queueRef.current = next;
    setQueue(next);
  }, []);

  const flushHistory = useCallback(() => {
    const listened = listenedRef.current;
    if (listened.id && listened.ms > 1000) {
      void apiRef.current?.history
        .record(listened.id, Math.round(listened.ms))
        .catch(() => {});
    }
    listenedRef.current = { id: null, ms: 0 };
  }, []);

  const setCurrentFromQueue = useCallback(() => {
    const q = queueRef.current;
    const id = q ? currentId(q) : null;
    const song = id ? songsRef.current[id] ?? null : null;
    setPositionMs(0);
    positionRef.current = 0;
    setDurationMs(0);
    lastPositionRef.current = 0;
    listenedRef.current = { id: id ?? null, ms: 0 };
    if (song && playlistRef.current) {
      playlistRef.current.updateLockScreenMetadata(metadataOf(song));
      if (serverRef.current && tokenRef.current) {
        void cacheCover(serverRef.current, tokenRef.current, song.id).then((artwork) => {
          if (artwork && playlistRef.current) {
            playlistRef.current.updateLockScreenMetadata(metadataOf(song, artwork));
          }
        });
      }
    }
  }, []);

  const persistSnapshot = useCallback(() => {
    const q = queueRef.current;
    if (!q) {
      void removeKey(QUEUE_KEY);
      return;
    }
    const snapshot: QueueSnapshot = {
      queue: q,
      songs: Object.values(songsRef.current),
      positionMs: positionRef.current,
    };
    void setJson(QUEUE_KEY, snapshot);
  }, []);

  const schedulePersist = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(persistSnapshot, 2000);
  }, [persistSnapshot]);

  // 队列一变就尽快落盘；2s debounce 在开发热重载/重启时经常来不及，
  // 下次启动就会恢复成旧队列。
  useEffect(() => {
    if (!queue) return;
    const timer = setTimeout(persistSnapshot, 350);
    return () => clearTimeout(timer);
  }, [persistSnapshot, queue]);

  // 音频会话：静音开关也出声、后台播放、不跟别的 app 混音。
  useEffect(() => {
    void setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      shouldRouteThroughEarpiece: false,
      interruptionMode: 'doNotMix',
    }).catch(() => {});
  }, []);

  // Warm the next few tracks while the current one streams. Current playback keeps
  // using the native HTTP source; cached files are picked up on the next queue build
  // and by the next app launch.
  useEffect(() => {
    const q = queue;
    const server = serverRef.current;
    const token = tokenRef.current;
    if (!q || !server) return;
    for (const index of [q.cursor, q.cursor + 1, q.cursor + 2]) {
      const trackIndex = q.order[index];
      if (trackIndex == null) continue;
      const song = songs[q.trackIds[trackIndex]];
      if (song) void ensureAudioCached(server, token, song);
    }
  }, [queue, songs]);

  const buildPlaylist = useCallback(
    (server: string, token: string | null, q: QueueState, allSongs: Record<number, Song>, startAtMs = 0, autoplay = true) => {
      try {
        stopPlaylist(playlistRef.current);
        playlistRef.current = null;
        const sources = q.order
          .map((idx) => q.trackIds[idx])
          .filter((id): id is number => typeof id === 'number')
          .map((id) => {
            const song = allSongs[id];
            const cached = song ? getCachedAudioUri(song) : null;
            return {
              uri: cached ?? mediaUrl(server, '/api/stream/' + id),
              headers: cached ? undefined : authHeaders(token),
              name: song?.title ?? undefined,
            };
          });
        if (sources.length === 0) {
          playlistRef.current = null;
          setQueueState(null);
          setPlaying(false);
          return;
        }
        const playlist = createAudioPlaylist({
          sources,
          loop: loopOf(q.mode),
          updateInterval: 500,
        });
        playlistRef.current = playlist;
        // Keep the native playlist at unity gain; Android stream volume is controlled
        // by the system, but never let a stale/default player volume attenuate it.
        playlist.volume = 1;
        playlist.addListener('playlistStatusUpdate', (status: AudioPlaylistStatus) => {
          // 旧 playlist 的 pause/destroy 事件可能晚到；只认当前这一个。
          if (playlistRef.current !== playlist) return;
          // While CDN/Tunnel buffering, keep the optimistic icon from a tap.
          if (!status.isBuffering || status.playing) setPlaying(status.playing);
          setBuffering(status.isBuffering);
          setPositionMs(status.currentTime * 1000);
          positionRef.current = status.currentTime * 1000;
          setDurationMs((status.duration || 0) * 1000);
          const delta = status.currentTime * 1000 - lastPositionRef.current;
          // 只有真正播放中的时间才计入历史；恢复队列/prebuffer 的 currentTime
          // 增长不能算成用户听过。
          if (status.playing && delta > 0 && delta < 2000) {
            if (listenedRef.current.id !== null) listenedRef.current.ms += delta;
          }
          lastPositionRef.current = status.currentTime * 1000;
          if (status.didJustFinish && q.mode === 'order' && status.currentIndex >= status.trackCount - 1) {
            setPlaying(false);
          }
          schedulePersist();
        });
        playlist.addListener('trackChanged', ({ currentIndex }: { currentIndex: number }) => {
          if (playlistRef.current !== playlist) return;
          flushHistory();
          const latest = queueRef.current;
          if (!latest || currentIndex < 0) return;
          if (latest.cursor !== currentIndex) {
            const nextState = { ...latest, cursor: currentIndex };
            setQueueState(nextState);
          }
          setCurrentFromQueue();
          schedulePersist();
        });
        const song = allSongs[currentId(q) ?? -1];
        if (song) {
          playlist.setActiveForLockScreen(true, metadataOf(song), {
            showNextTrack: true,
            showPreviousTrack: true,
          });
          if (token) {
            void cacheCover(server, token, song.id).then((artwork) => {
              if (artwork && playlistRef.current === playlist) {
                playlist.updateLockScreenMetadata(metadataOf(song, artwork));
              }
            });
          }
        }
        const cursor = Math.min(Math.max(q.cursor, 0), sources.length - 1);
        playlist.skipTo(cursor);
        if (startAtMs > 0) playlist.seekTo(startAtMs / 1000);
        if (autoplay) playlist.play();
        lastPositionRef.current = startAtMs;
        setPositionMs(startAtMs);
        setCurrentFromQueue();
      } catch (e) {
        setError(messageOf(e));
        setPlaying(false);
      }
    },
    [flushHistory, schedulePersist, setCurrentFromQueue, setQueueState],
  );

  const stopAndClear = useCallback(() => {
    flushHistory();
    stopPlaylist(playlistRef.current);
    playlistRef.current = null;
    setQueueState(null);
    songsRef.current = {};
    setSongs({});
    setPlaying(false);
    setBuffering(false);
    setPositionMs(0);
    setDurationMs(0);
    void removeKey(QUEUE_KEY);
  }, [flushHistory, setQueueState]);

  const playList = useCallback(
    (list: Song[], startId?: number, mode?: PlayMode) => {
      const { serverUrl, token } = session;
      if (!serverUrl || !token || list.length === 0) return;
      // 点列表/专辑「播放全部」会直接替换队列；先把上一首听完的部分记账，
      // 否则用户一首首点着听，历史里永远没有数据。
      flushHistory();
      const ids = list.map((s) => s.id);
      const nextQueue = createQueue(ids, mode ?? queueRef.current?.mode ?? 'order', startId ?? ids[0]);
      const map: Record<number, Song> = {};
      list.forEach((s) => {
        map[s.id] = s;
      });
      setSongs(map);
      songsRef.current = map;
      setQueueState(nextQueue);
      setError(null);
      buildPlaylist(serverUrl, token, nextQueue, map, 0, true);
      schedulePersist();
    },
    [buildPlaylist, flushHistory, schedulePersist, session, setQueueState],
  );

  const playSong = useCallback(
    (song: Song) => {
      playList([song], song.id);
    },
    [playList],
  );

  const toggle = useCallback(() => {
    const playlist = playlistRef.current;
    if (!playlist) return;
    const next = !playing;
    // Optimistic UI: slow tunnel can take seconds before native status arrives.
    setPlaying(next);
    if (next) playlist.play();
    else playlist.pause();
  }, [playing]);

  const next = useCallback(() => {
    const q = queueRef.current;
    const playlist = playlistRef.current;
    if (!q || !playlist) return;
    flushHistory();
    if (q.mode === 'repeat-one') {
      playlist.seekTo(0);
      return;
    }
    const nextState = nextQueue(q);
    if (isFinished(nextState)) {
      playlist.pause();
      setQueueState(nextState);
      return;
    }
    // 用原生 advanceToNextItem，而不是 skipTo(index)：
    // AVQueuePlayer 的 skipTo 会重建 items，偶发重建成新 item 但旧 item 继续出声。
    // 先 pause 确保旧曲立刻停，再 next 换 item，最后恢复播放态。
    const wasPlaying = playlist.playing;
    playlist.pause();
    setQueueState(nextState);
    playlist.next();
    setCurrentFromQueue();
    if (wasPlaying) playlist.play();
    schedulePersist();
  }, [flushHistory, schedulePersist, setCurrentFromQueue, setQueueState]);

  const prev = useCallback(() => {
    const q = queueRef.current;
    const playlist = playlistRef.current;
    if (!q || !playlist) return;
    flushHistory();
    const nextState = prevQueue(q);
    const wasPlaying = playlist.playing;
    playlist.pause();
    setQueueState(nextState);
    playlist.skipTo(nextState.cursor);
    setCurrentFromQueue();
    if (wasPlaying) playlist.play();
    schedulePersist();
  }, [flushHistory, playing, schedulePersist, setCurrentFromQueue, setQueueState]);

  const seek = useCallback((ms: number) => {
    setPositionMs(ms);
    positionRef.current = ms;
    lastPositionRef.current = ms;
    playlistRef.current?.seekTo(ms / 1000);
    schedulePersist();
  }, [schedulePersist]);

  const setMode = useCallback(
    (mode: PlayMode) => {
      const q = queueRef.current;
      const { serverUrl, token } = session;
      if (!q || !serverUrl) return;
      const nextState = setModeQueue(q, mode);
      const wasPlaying = playing;
      const position = positionMs;
      setQueueState(nextState);
      buildPlaylist(serverUrl, token, nextState, songsRef.current, position, wasPlaying);
    },
    [buildPlaylist, playing, positionMs, session, setQueueState],
  );

  const jump = useCallback(
    (id: number) => {
      const q = queueRef.current;
      const playlist = playlistRef.current;
      if (!q || !playlist) return;
      flushHistory();
      const nextState = jumpTo(q, id);
      const wasPlaying = playlist.playing;
      playlist.pause();
      setQueueState(nextState);
      playlist.skipTo(nextState.cursor);
      setCurrentFromQueue();
      if (wasPlaying) playlist.play();
      schedulePersist();
    },
    [flushHistory, playing, schedulePersist, setCurrentFromQueue, setQueueState],
  );

  const playNext = useCallback(
    (song: Song) => {
      const q = queueRef.current;
      const { serverUrl, token } = session;
      if (!q || !serverUrl) {
        playSong(song);
        return;
      }
      const map = { ...songsRef.current, [song.id]: song };
      songsRef.current = map;
      setSongs(map);
      const nextState = playNextQueue(q, song.id);
      setQueueState(nextState);
      buildPlaylist(serverUrl, token, nextState, map, positionMs, playing);
    },
    [buildPlaylist, playSong, playing, positionMs, session, setQueueState],
  );

  // 恢复上次队列（暂停态，不自动出声）。
  useEffect(() => {
    if (!session.ready || !session.token || !session.serverUrl || restoredRef.current) return;
    restoredRef.current = true;
    void (async () => {
      const snapshot = await getJson<QueueSnapshot | null>(QUEUE_KEY, null);
      if (!snapshot || !snapshot.queue || snapshot.queue.trackIds.length === 0) return;
      if (playlistRef.current) return;
      const map: Record<number, Song> = {};
      snapshot.songs.forEach((song) => {
        map[song.id] = song;
      });
      setSongs(map);
      songsRef.current = map;
      setQueueState(snapshot.queue);
      buildPlaylist(
        session.serverUrl as string,
        session.token,
        snapshot.queue,
        map,
        snapshot.positionMs,
        false,
      );
    })();
  }, [buildPlaylist, session.ready, session.serverUrl, session.token, setQueueState]);

  // 退出登录：停止并清空，别让下一个账号听到上一个账号的队列。
  useEffect(() => {
    if (session.ready && !session.token) {
      restoredRef.current = false;
      stopAndClear();
    }
  }, [session.ready, session.token, stopAndClear]);

  useEffect(() => {
    return () => {
      // 不要在这里 flushHistory：开发热重载/App 重启会把恢复队列误记成播放。
      stopPlaylist(playlistRef.current);
      playlistRef.current = null;
    };
  }, []);

  const current = useMemo(() => {
    if (!queue) return null;
    const id = currentId(queue);
    return id ? songs[id] ?? null : null;
  }, [queue, songs]);

  const mode = queue?.mode ?? 'order';

  const value: PlayerValue = {
    queue,
    songs,
    current,
    playing,
    buffering,
    positionMs,
    durationMs,
    mode,
    error,
    playList,
    playSong,
    toggle,
    next,
    prev,
    seek,
    setMode,
    jumpTo: jump,
    playNext,
    clear: stopAndClear,
  };

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer(): PlayerValue {
  const value = useContext(PlayerContext);
  if (!value) throw new Error('usePlayer 必须在 PlayerProvider 里');
  return value;
}
