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
  playNext as queuePlayNext,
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
  /** 0~1。**本地**偏好（后端没有 volume 键），随播放现场一起存 localStorage。 */
  volume: number;
  setVolume: (v: number) => void;
  /** 队列里的曲目（按播放顺序），给「正在播放」页的队列标签用。 */
  queueSongs: Song[];
  /** 跳到队列里的第 i 个（按播放顺序）。 */
  jumpToQueueIndex: (index: number) => void;
  /**
   * 「下一首播放」：插到当前这首后面，不打断正在放的。
   * 队列空 / 已放完时等价于「就放它」。
   */
  playNext: (song: Song) => void;
}

const PlayerContext = createContext<PlayerValue | null>(null);

const MODE_ORDER: PlayMode[] = ['order', 'shuffle', 'repeat-all', 'repeat-one'];

/**
 * 播放现场的持久化键。
 *
 * **只存本地**：画布区块 ⑨ 定的是「队列由前端维护，后端不持久化」，2026-10-16 删掉的
 * 断点续播是**服务端**那一版（`user_settings`）。「关掉标签页再回来接着听」用
 * localStorage 就够，不欠后端一列数据 —— 用户 2026-11-06 要的也是这个。
 */
const SAVE_KEY = 'music-robot.player.v1';

/** 存下来的现场：队列 + 队列里的曲目（整对象，省一次请求）+ 播到哪 + 音量。 */
interface SavedPlayer {
  v: 1;
  /** 只存队列里用到的曲目，不是整个曲库的缓存。 */
  songs: Song[];
  trackIds: number[];
  order: number[];
  cursor: number;
  mode: PlayMode;
  positionMs: number;
  volume: number;
}

/**
 * 写盘节流：`timeupdate` 约 4Hz，每帧都写等于把 localStorage 当同步 IO 热点。
 * 1 秒一次，外加关页面时补一次（pagehide）—— 最多丢 1 秒进度。
 */
const SAVE_EVERY_MS = 1000;

/** 读上次的现场。**任何一处不合法就当没有** —— 别用坏数据把播放器搞崩。 */
function readSaved(): SavedPlayer | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<SavedPlayer>;
    if (p.v !== 1) return null;
    if (!Array.isArray(p.songs) || !Array.isArray(p.trackIds) || !Array.isArray(p.order)) {
      return null;
    }
    if (p.trackIds.length === 0 || p.order.length === 0) return null;
    if (typeof p.cursor !== 'number' || p.cursor < 0 || p.cursor >= p.order.length) return null;
    if (typeof p.mode !== 'string' || !MODE_ORDER.includes(p.mode as PlayMode)) return null;
    return {
      v: 1,
      songs: p.songs as Song[],
      trackIds: p.trackIds as number[],
      order: p.order as number[],
      cursor: p.cursor,
      mode: p.mode as PlayMode,
      positionMs: typeof p.positionMs === 'number' && p.positionMs > 0 ? p.positionMs : 0,
      volume: typeof p.volume === 'number' ? Math.max(0, Math.min(1, p.volume)) : 1,
    };
  } catch {
    // 隐私模式 / 存储被禁用 / JSON 坏了 —— 都按「没有现场」处理
    return null;
  }
}


/** 恢复现场的续播点（`{ 哪首, 多少毫秒 }`）。没有现成现场、或位置是 0 就返回 null。 */
function resumePointOf(saved: SavedPlayer | null): { id: number; ms: number } | null {
  if (!saved || saved.positionMs <= 0) return null;
  const at = saved.order[saved.cursor];
  const id = at === undefined ? undefined : saved.trackIds[at];
  if (id === undefined) return null;
  return { id, ms: saved.positionMs };
}

/**
 * 单次 `timeupdate` 的间隔超过它就算「跳变」，不计入收听时长。
 *
 * `timeupdate` 约 4Hz，正常增量 ~250ms。拖动进度条 / 刚 seek 完的第一帧
 * 都会产生一大跳 —— 那些不是「听」出来的时间。
 */
const LISTEN_JUMP_MS = 1500;

/**
 * 系统媒体面板（macOS 控制中心 / 锁屏、Windows 媒体浮层、Chrome 的媒体键弹层）。
 *
 * 不接这个 API 的话，面板上显示的是**网页标题**（「music-robot」）加 Chrome 的图标、
 * 时长那一行还是「–」—— 用户 2026-11-21 截图问「播放的时候相关信息能显示在这吗」。
 *
 * 接进来做三件事：
 *   1. 元信息：标题 / 歌手 / 专辑 / 封面（封面走 `/api/songs/{id}/cover`，带登录 cookie）；
 *   2. 播放状态：playing / paused，面板上的进度条和按钮跟着变；
 *   3. 面板上那几颗键的回调 —— 不设的话「上一首 / 下一首」是空的。
 *
 * 回调放 ref 里：`onPrev` 这类是每帧新建的箭头函数，直接进依赖会让 handler 被反复重装
 * （`positionMs` 每秒变四次）。
 */
function useMediaSession({
  song,
  playing,
  positionMs,
  durationMs,
  onToggle,
  onPrev,
  onNext,
  onSeek,
}: {
  song: Song | null;
  playing: boolean;
  positionMs: number;
  durationMs: number;
  onToggle: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (ms: number) => void;
}) {
  const supported = typeof navigator !== 'undefined' && 'mediaSession' in navigator;
  const cb = useRef({ onToggle, onPrev, onNext, onSeek });
  cb.current = { onToggle, onPrev, onNext, onSeek };

  // 元信息：换歌才更新，封面 URL 里带歌曲 id
  useEffect(() => {
    if (!supported) return;
    if (!song) {
      navigator.mediaSession.metadata = null;
      return;
    }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.title ?? '未知曲目',
      artist: song.artists ?? '',
      album: song.album ?? '',
      // 不写 `type`：封面有 png 也有 jpeg（实测这张是 1.7MB 的 png），
      // 写死 image/jpeg 只是给系统一个错的 MIME 提示。
      artwork: [
        {
          src: new URL(api.library.coverUrl(song.id), window.location.origin).href,
          sizes: '512x512',
        },
      ],
    });
  }, [supported, song]);

  useEffect(() => {
    if (!supported) return;
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }, [supported, playing]);

  // 进度条：位置或时长变了就报一次。duration 为 0 时不能调，会被拒。
  useEffect(() => {
    if (!supported || durationMs <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: durationMs / 1000,
        position: Math.min(positionMs, durationMs) / 1000,
        playbackRate: 1,
      });
    } catch {
      // 只影响面板上的进度条，不影响播放
    }
  }, [supported, positionMs, durationMs]);

  useEffect(() => {
    if (!supported) return;
    const ms = navigator.mediaSession;
    /** 浏览器可能不认某个 action（抛异常），逐个兜住。 */
    const on = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // 这个 action 不受支持：跳过
      }
    };
    on('play', () => {
      if (!playing) cb.current.onToggle();
    });
    on('pause', () => {
      if (playing) cb.current.onToggle();
    });
    on('stop', () => {
      if (playing) cb.current.onToggle();
    });
    on('previoustrack', () => cb.current.onPrev());
    on('nexttrack', () => cb.current.onNext());
    on('seekto', (d) => {
      if (typeof d.seekTime === 'number') cb.current.onSeek(d.seekTime * 1000);
    });
    return () => {
      for (const a of [
        'play',
        'pause',
        'stop',
        'previoustrack',
        'nexttrack',
        'seekto',
      ] as MediaSessionAction[]) {
        on(a, null);
      }
    };
  }, [supported, playing]);
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<AudioAdapter | null>(null);
  // resolveSrc 里那个 blob 绕法的来龙去脉见 lib/client.ts 的注释
  if (!audioRef.current) audioRef.current = createAudioAdapter({ resolveSrc: resolveMediaUrl });
  const audio = audioRef.current;

  /**
   * 上次关页面时的现场。**只读一次**（首个渲染之前），之后一切以内存状态为准 ——
   * 每次渲染都去读 localStorage 会让「存」和「读」互相打架。
   */
  const [restored] = useState(readSaved);

  const [queue, setQueue] = useState<QueueState>(() =>
    restored
      ? {
          trackIds: restored.trackIds,
          order: restored.order,
          cursor: restored.cursor,
          mode: restored.mode,
        }
      : createQueue([]),
  );
  const [songs, setSongs] = useState<Map<number, Song>>(
    () => new Map((restored?.songs ?? []).map((s) => [s.id, s])),
  );
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(() => restored?.positionMs ?? 0);
  const [durationMs, setDurationMs] = useState(0);
  // 音量是**本地**偏好（后端 settings 里没有 volume 键），元素不重建所以换歌保留。
  const [volume, setVolumeState] = useState(() => restored?.volume ?? 1);

  /**
   * 恢复现场时那次 load 要**定位到上次的位置**，但**不自动播**：浏览器会拦自动播放，
   * 而且没人希望一打开页面就出声。只用一次 —— 换歌之后正常从头播。
   */
  const [resumeOnce] = useState(() => resumePointOf(restored));
  const resumeRef = useRef(resumeOnce);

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

  // 恢复出来的音量要真的落到元素上（新元素默认 1.0）
  useEffect(() => {
    audio.setVolume(volume);
  }, [audio, volume]);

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
    /**
     * 续播点：只有「恢复现场」那一次有（见 resumeRef）。
     *
     * ⚠️ **不在这里清空**：`simplified` 的 StrictMode 会把 effect 跑两遍
     * （挂载 → 立刻卸载 → 再挂载），第一次被 cleanup 取消之后如果已经清空，
     * 第二次就退化成「从头自动播」——开发环境里表现为「刷新后进度归零」
     * 且试图自动出声。真正定位成功的那一刻再清（见下面）。
     */
    const resume = resumeRef.current;
    setPositionMs(resume && resume.id === currentTrackId ? resume.ms : 0);
    // 必须**先 await load 再 play**：src 是异步才设上的，
    // 提前 play() 会静默无效（踩过一次，现象是 readyState=4 但 paused=true）。
    void (async () => {
      try {
        await audio.load(`/api/stream/${currentTrackId}`);
        if (!alive) return;
        // 暂停态的时长要自己填 —— 没有 timeupdate 事件，进度条会一直是 0:00 / 0%
        setDurationMs(audio.durationMs());
        if (resume && resume.id === currentTrackId) {
          resumeRef.current = null; // 定位成功，这条续播点用掉了（换歌之后从头播）
          audio.seekMs(resume.ms);
          setPositionMs(audio.currentMs());
          return;
        }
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


  /**
   * 把现场写回 localStorage。
   *
   * 依赖里带 `positionMs` 是为了「暂停之后关页面，位置也是对的」——
   * 播放中它 4Hz 变，靠 SAVE_EVERY_MS 节流成 1 秒一次；暂停后它就停在那儿了。
   */
  const buildSaved = useCallback((): SavedPlayer | null => {
    if (queue.trackIds.length === 0) return null;
    const ids = new Set(queue.trackIds);
    return {
      v: 1,
      songs: [...songs.values()].filter((s) => ids.has(s.id)),
      trackIds: [...queue.trackIds],
      order: [...queue.order],
      cursor: queue.cursor,
      mode: queue.mode,
      positionMs,
      volume,
    };
  }, [queue, songs, positionMs, volume]);

  const buildSavedRef = useRef(buildSaved);
  buildSavedRef.current = buildSaved;

  const lastSaveRef = useRef(0);
  useEffect(() => {
    const data = buildSaved();
    if (!data) {
      // 队列空了就把旧现场删掉 —— 否则下次启动会恢复出一首「已经不存在的」歌
      try {
        localStorage.removeItem(SAVE_KEY);
      } catch {
        /* 存不了就存不了 */
      }
      return;
    }
    const wait = Math.max(0, SAVE_EVERY_MS - (Date.now() - lastSaveRef.current));
    const timer = window.setTimeout(() => {
      lastSaveRef.current = Date.now();
      try {
        localStorage.setItem(SAVE_KEY, JSON.stringify(data));
      } catch {
        /* 隐私模式 / 配额满：播放本身不该因此受影响 */
      }
    }, wait);
    return () => window.clearTimeout(timer);
  }, [buildSaved]);

  // 关标签页 / 切到后台时立刻补一次，别让最后不到 1 秒的进度白丢
  useEffect(() => {
    const flush = () => {
      const data = buildSavedRef.current();
      if (!data) return;
      try {
        localStorage.setItem(SAVE_KEY, JSON.stringify(data));
      } catch {
        /* 同上 */
      }
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
    };
  }, []);

  /**
   * 「下一首播放」。曲目对象要一起塞进 `songs` —— 队列只存 id，
   * 不然轮到它的时候播放条上拿不到歌名（`queueSongs` 是从 map 里查的）。
   */
  const playNext = useCallback((song: Song) => {
    setSongs((m) => {
      const copy = new Map(m);
      copy.set(song.id, song);
      return copy;
    });
    setQueue((q) => queuePlayNext(q, song.id));
  }, []);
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

  // 系统媒体面板（macOS 控制中心）—— 见 useMediaSession 的注释。
  // 放在这里是因为要等 toggle / seek 都定义完。
  useMediaSession({
    song: currentTrackId == null ? null : (songs.get(currentTrackId) ?? null),
    playing,
    positionMs,
    durationMs,
    onToggle: toggle,
    onPrev: () => setQueue((q) => prev(q)),
    onNext: () => setQueue((q) => next(q)),
    onSeek: seek,
  });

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
      playNext,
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
      playNext,
    ],
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}

/**
 * 退出登录 / 令牌失效时把「播放现场」清掉。
 *
 * 不清的话，换个人登录会先看到上一个人的队列和歌名 —— 不算越权（媒体接口本来就按
 * 登录态隔离），但很怪。播放条的**位置**和「收起」状态是布局偏好，不跟着清。
 */
export function clearPlayerSave() {
  try {
    localStorage.removeItem(SAVE_KEY);
  } catch {
    /* 存储读不到就算了，本来也没有东西可清 */
  }
}

export function usePlayer(): PlayerValue {
  const v = useContext(PlayerContext);
  if (!v) throw new Error('usePlayer 必须在 PlayerProvider 内使用');
  return v;
}

export { MODE_ORDER };
