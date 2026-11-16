import type { ReactNode } from 'react';
import type { Song } from '@music-robot/core';
import { useToast } from '@/components/toast.tsx';
import { usePlayer } from '@/lib/player.tsx';

/**
 * 集合的主操作：「播放全部」+「随机」。
 *
 * 每个列表 / 集合页都有这一对，而且**行为必须一致** —— 抄两遍迟早出现
 * 「这里从头播、那里从第 0 首开始」这种差别。所以只有这一份。
 *
 * 随机用 Fisher-Yates 洗牌后整队替换：不 shuffle 的话「随机」其实就是「从头播」。
 *
 * **随机只取前 50 首**（用户 2026-11-06：「这个随机功能改成随机 50 首就行了」）：
 * 收藏夹 / 曲库动辄几百上千首，整库塞进队列既没意义（你根本听不完），
 * 又让「下一首播放」「队列」那些操作变得难用。集合本身不足 50 首时全放。
 */
const SHUFFLE_LIMIT = 50;

export function PlayAllBar({ songs, children }: { songs: Song[]; children?: ReactNode }) {
  const player = usePlayer();
  const toast = useToast();
  const disabled = songs.length === 0;

  function shuffle() {
    const list = [...songs];
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = list[i];
      list[i] = list[j] as Song;
      list[j] = tmp as Song;
    }
    const picked = list.slice(0, SHUFFLE_LIMIT);
    player.playList(picked, 0);
    toast(`随机播放 ${picked.length} 首`);
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={() => player.playList(songs, 0)}
        className="flex h-9 items-center gap-2 rounded-full bg-accent-strong px-4 text-nav font-medium text-canvas transition-colors hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-40"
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
