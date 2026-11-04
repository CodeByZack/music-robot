import type { ReactNode } from 'react';
import type { Song } from '@music-robot/core';
import { usePlayer } from '@/lib/player.tsx';

/**
 * 集合的主操作：「播放全部」+「随机」。
 *
 * 每个列表 / 集合页都有这一对，而且**行为必须一致** —— 抄两遍迟早出现
 * 「这里从头播、那里从第 0 首开始」这种差别。所以只有这一份。
 *
 * 随机用 Fisher-Yates 洗牌后整队替换：不 shuffle 的话「随机」其实就是「从头播」。
 */
export function PlayAllBar({ songs, children }: { songs: Song[]; children?: ReactNode }) {
  const player = usePlayer();
  const disabled = songs.length === 0;

  function shuffle() {
    const list = [...songs];
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = list[i];
      list[i] = list[j] as Song;
      list[j] = tmp as Song;
    }
    player.playList(list, 0);
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={() => player.playList(songs, 0)}
        className="flex h-9 items-center gap-2 rounded-full bg-accent px-4 text-nav font-medium text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <svg className="ico-sm" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
          <path d="M5 3.5v9L13 8z" />
        </svg>
        播放全部
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={shuffle}
        className="flex h-9 items-center gap-2 rounded-full bg-surface px-4 text-nav text-ink-2 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
      >
        <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M2 5h2.5l7 6H14" />
          <path d="M2 11h2.5l7-6H14" />
          <path d="M12 3.2 14 5l-2 1.8" />
          <path d="M12 9.2 14 11l-2 1.8" />
        </svg>
        随机
      </button>
      <span className="flex-1" />
      {children}
    </div>
  );
}
