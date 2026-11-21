import { useState } from 'react';
import type { Song } from '@music-robot/core';
import { Dialog } from '@/components/dialog.tsx';
import { EmptyState } from '@/components/empty-state.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 「添加到歌单」弹窗。
 *
 * 以前是歌单行菜单里的**二级列表**（点「添加到歌单」向右展开）。改成弹窗的原因：
 * 曲目表的 ⋯ 在窗口右端，二级菜单会被裁掉；歌单一多就滚不动，而且它跟
 * 「下一首播放 / 编辑歌曲信息」这些一次性动作并列，展开后反而看不出是个列表。
 *
 * 现在：点菜单项 → 弹窗列出全部歌单 → 点一个就加进去并关闭。
 */
export function AddToPlaylistDialog({ song, onClose }: { song: Song; onClose: () => void }) {
  const toast = useToast();
  const load = () => api.playlists.list();
  const { data, error, loading } = useAsync(load, []);
  /** 正在加的那个歌单 id —— 只禁用它自己，其余仍可点。 */
  const [busy, setBusy] = useState<number | null>(null);

  function add(playlistId: number, name: string) {
    setBusy(playlistId);
    api.playlists
      .addSong(playlistId, song.id)
      .then(() => {
        // 后端对重复添加返回 200 { added: false }，不是错误，所以不分支
        toast('已加入「' + name + '」');
        onClose();
      })
      .catch((e) => {
        toast(messageOf(e));
        setBusy(null);
      });
  }

  return (
    <Dialog title="添加到歌单" onClose={onClose} width={420}>
      <div className="max-h-[52vh] overflow-auto px-2 py-2">
        {loading && <p className="px-3 py-6 text-center text-sm text-foreground/40">读取中…</p>}
        {error && <p className="px-3 py-6 text-center text-sm text-destructive">{error}</p>}
        {data && data.items.length === 0 && (
          <EmptyState
            title="还没有歌单"
            hint="先去「歌单」页建一个，再回来添加。"
            action={{ label: '去歌单页', to: '/playlists' }}
          />
        )}
        {data?.items.map((pl) => (
          <button
            key={pl.id}
            type="button"
            disabled={busy === pl.id}
            onClick={() => add(pl.id, pl.name)}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-accent disabled:opacity-40"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-md bg-secondary text-xs text-muted-foreground">
              ♪
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-foreground/70">{pl.name}</span>
              {pl.description && (
                <span className="block truncate text-xs text-foreground/40">{pl.description}</span>
              )}
            </span>
            <span className="shrink-0 text-xs text-foreground/40">{busy === pl.id ? '添加中…' : '添加'}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
