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
  createQueue,
  currentId,
  next,
  prev,
  replaceQueue,
  setMode as setQueueMode,
  type PlayMode,
  type QueueState,
  type Song,
} from '@music-robot/core';
import { createAudioAdapter, type AudioAdapter } from '@/adapters/audio.web.ts';
import { api, resolveMediaUrl } from '@/lib/client.ts';

interface PlayerValue {
  queue: QueueState;
  song: Song | null;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  /** 从一份列表开始播；`index` 是起始位置。 */
  playList: (songs: Song[], index: number) => void;
  toggle: () => void;
  next: () => void;
  prev: () => void;
  seek: (ms: number) => void;
  cycleMode: () => void;
  /** 0~1。**本地**偏好（后端没有 volume 键），不落盘。 */
  volume: number;
  setVolume: (v: number) => void;
  /** 队列里的曲目（按播放顺序），给「正在播放」页的队列标签用。 */
  queueSongs: Song[];
  /** 跳到队列里的第 i 个（按播放顺序）。 */
  jumpToQueueIndex: (index: number) => void;
}

const PlayerContext = createContext<PlayerValue | null>(null);

const MODE_ORDER: PlayMode[] = ['order', 'shuffle', 'repeat-all', 'repeat-one'];

/**
 * 单次 `timeupdate` 的间隔超过它就算「跳变」，不计入收听时长。
 *
 * `timeupdate` 约 4Hz，正常增量 ~250ms。拖动进度条 / 刚 seek 完的第一帧
 * 都会产生一大跳 —— 那些不是「听」出来的时间。
 */
const LISTEN_JUMP_MS = 1500;

export function PlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<AudioAdapter | null>(null);
  // resolveSrc 里那个 blob 绕法的来龙去脉见 lib/client.ts 的注释
  if (!audioRef.current) audioRef.current = createAudioAdapter({ resolveSrc: resolveMediaUrl });
  const audio = audioRef.current;

  const [queue, setQueue] = useState<QueueState>(() => createQueue([]));
  const [songs, setSongs] = useState<Map<number, Song>>(() => new Map());
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  // 音量是**本地**偏好（后端 settings 里没有 volume 键），元素不重建所以换歌保留。
  const [volume, setVolumeState] = useState(1);

  // 想在「由 ended 推进队列」时读到最新 queue，但 effect 依赖 queue 又会重复触发。
  // 用一个 ref 拿最新值，避免把 next() 塞进 effect 依赖里造成循环。
  const queueRef = useRef(queue);
  queueRef.current = queue;

  /**
   * 最后一次 `timeupdate` 记下的位置与时长，**只用来算这一次前进了多少** ——
   * 单次跳变（拖进度条、刚 seek 完的第一帧）不算「听」，见 LISTEN_JUMP_MS。
   *
   * ⚠️ 别改用 `audio.currentTime()` 代替它：Provider 卸载时事件 effect 的 cleanup 先跑，
   * 里面的 `audio.destroy()` 会把 `src` 清掉、`currentTime` 归零，
   * 那时读到的就是 0。
   */
  const lastPosRef = useRef<{ id: number; ms: number; dur: number } | null>(null);

  /**
   * **本次播放实际听了多久**（毫秒），以及它属于哪一首。
   *
   * 与 `lastPosRef`（播到哪）是两件事，别混：那个是**位置**，这个是**收听时长**。
   * 从头听 30 秒和从第 3 分钟听 30 秒，位置差 3 分钟，但「听了多久」都该是 30 秒。
   *
   * 一开始我直接拿位置当收听时长上报，实测立刻露馅：从 106 秒处听了几秒就换歌，
   * 却上报了 106041ms。播放统计要的是累计收听，所以按**正向增量**累加（见 timeupdate）。
   */
  const listenedRef = useRef<{ id: number; ms: number }>({ id: -1, ms: 0 });

  useEffect(() => {
    const offs = [
      audio.on('time', () => {
        const ms = audio.currentMs();
        const dur = audio.durationMs();
        setPositionMs(ms);
        setDurationMs(dur);
        const id = currentId(queueRef.current);
        if (id == null) return;
        const prev = lastPosRef.current;
        lastPosRef.current = { id, ms, dur };

        // 累加实际收听时长。只算「正常播放的前进」：
        // - 回拖 / 暂停后不动 → delta <= 0，不计；
        // - 拖动进度条、刚 seek 完的第一帧、以及从续播点起播 → delta 是一大跳，
        //   也不是「听」出来的，不计。
        // timeupdate 约 4Hz（正常增量 ~250ms），单次超过 1.5 秒必然是跳变而不是播放。
        // 换歌（id 变了）重新开始计数，别把上一首的时间累到这一首头上。
        const listened = listenedRef.current.id === id ? listenedRef.current.ms : 0;
        const delta = prev !== null && prev.id === id ? ms - prev.ms : 0;
        listenedRef.current = {
          id,
          ms: listened + (delta > 0 && delta < LISTEN_JUMP_MS ? delta : 0),
        };
      }),
      audio.on('playing', () => setPlaying(true)),
      audio.on('paused', () => setPlaying(false)),
      audio.on('ended', () => setQueue((q) => next(q))),
      audio.on('error', () => setPlaying(false)),
    ];
    return () => {
      offs.forEach((off) => off());
      audio.destroy();
    };
  }, [audio]);

  const currentTrackId = currentId(queue);

  // 队列里的曲目，按**播放顺序**排（随机会打乱 order）
  const queueSongs = queue.order
    .map((idx) => queue.trackIds[idx])
    .map((id) => (id === undefined ? undefined : songs.get(id)))
    .filter((s): s is Song => Boolean(s));

  // 队列光标一变就换源。`playing` 由 audio 的 playing/paused 事件回报，
  // 不在这里猜 —— 猜会导致 UI 与实际出声不一致。
  useEffect(() => {
    if (currentTrackId == null) return;
    let alive = true;
    setPositionMs(0);
    // 必须**先 await load 再 play**：src 是异步才设上的，
    // 提前 play() 会静默无效（踩过一次，现象是 readyState=4 但 paused=true）。
    void (async () => {
      try {
        await audio.load(`/api/stream/${currentTrackId}`);
        if (!alive) return;
        await audio.play();
      } catch {
        if (alive) setPlaying(false);
      }
    })();
    return () => {
      alive = false;
      // 只有真出过声的曲目才记历史：`last` 是最后一次 timeupdate 记下的曲目，
      // 与当前 id 对不上就说明这一首刚点就被换掉、一个字节都没播。
      const last = lastPosRef.current;
      if (last !== null && last.id === currentTrackId) {
        // 播放历史**也在这里落**，而不是开播时 —— 后端 `play_history.record` 是 INSERT
        // （没有 update），「开播记一条 + 离开补时长」会变成一次播放两条记录。
        // 二选一就选这里：每条历史都带得上实际收听时长（`duration_listened_ms`），
        // 「播放统计」才有数据基础；以前在开播时记、不传时长，那一列**永远是 NULL**。
        //
        // 时长为 0 就不记：那是「点了一下立刻换歌」，没有任何有效播放 ——
        // 记一条 0 秒的历史只会把「最近播放」灌满噪声。
        // 失败不打断播放 —— 历史是锦上添花。
        const listened = listenedRef.current;
        if (listened.id === last.id && listened.ms > 0) {
          void api.history.record(last.id, Math.round(listened.ms)).catch(() => {});
        }
      }
    };
  }, [audio, currentTrackId]);

  const playList = useCallback((list: Song[], index: number) => {
    const map = new Map(list.map((s) => [s.id, s]));
    setSongs(map);
    setQueue((q) => {
      const ids = list.map((s) => s.id);
      const startAt = list[index]?.id;
      // 保持当前模式；从空队列起步时 createQueue 会把起始曲放在第 0 位
      return q.trackIds.length === 0
        ? createQueue(ids, q.mode, startAt)
        : replaceQueue(q, ids, startAt);
    });
  }, []);

  const toggle = useCallback(() => {
    const id = currentId(queueRef.current);
    if (id == null) return;
    if (audioRef.current === null) return;
    if (playing) {
      audio.pause();
    } else {
      void audio.play().catch(() => setPlaying(false));
    }
  }, [audio, playing]);

  const seek = useCallback(
    (ms: number) => {
      audio.seekMs(ms);
      setPositionMs(ms);
    },
    [audio],
  );

  const cycleMode = useCallback(() => {
    setQueue((q) => {
      const at = MODE_ORDER.indexOf(q.mode);
      const nextMode = MODE_ORDER[(at + 1) % MODE_ORDER.length] as PlayMode;
      // 交给 core 处理「切随机时当前这首歌必须留在原地」
      return setQueueMode(q, nextMode);
    });
  }, []);

  const setVolume = useCallback(
    (v: number) => {
      const clamped = Math.max(0, Math.min(1, v));
      audio.setVolume(clamped);
      setVolumeState(clamped);
    },
    [audio],
  );

  const value = useMemo<PlayerValue>(
    () => ({
      queue,
      song: currentTrackId == null ? null : (songs.get(currentTrackId) ?? null),
      playing,
      positionMs,
      durationMs,
      playList,
      toggle,
      next: () => setQueue((q) => next(q)),
      prev: () => setQueue((q) => prev(q)),
      seek,
      cycleMode,
      volume,
      setVolume,
      queueSongs,
      jumpToQueueIndex: (index: number) => setQueue((q) => ({ ...q, cursor: index })),
    }),
    [
      queue,
      currentTrackId,
      songs,
      playing,
      positionMs,
      durationMs,
      playList,
      toggle,
      seek,
      cycleMode,
      volume,
      setVolume,
      queueSongs,
    ],
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

export function usePlayer(): PlayerValue {
  const v = useContext(PlayerContext);
  if (!v) throw new Error('usePlayer 必须在 PlayerProvider 内使用');
  return v;
}

export { MODE_ORDER };
