import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Playlist, PlaylistDetail, Song } from '@music-robot/core';
import { CollectionHeader } from '@/components/collection-header.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { Dialog } from '@/components/dialog.tsx';
import { Page } from '@/components/page.tsx';
import { PlayAllBar } from '@/components/play-all.tsx';
import { DetailSkeleton } from '@/components/skeleton.tsx';
import SongTable from '@/components/song-table.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { useDensity } from '@/lib/density.ts';
import { messageOf } from '@/lib/session.tsx';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

/**
 * 歌单详情：看曲目 + 属主能改（改名 / 描述 / 可见性 / 排序 / 移除曲目 / 删歌单）。
 *
 * ## 为什么所有编辑入口都挂在 is_owner 上
 *
 * 后端权限是「看得见就能读，只有 owner 能改」，而**别人的公开歌单你也能打开**。
 * 所以这一页对非属主必须是只读的：不是「点了才 403」，而是**根本不画那些按钮**。
 *
 * ## 排序：拖拽 + 「上移 / 下移」两条路
 *
 * HTML5 拖拽在触屏上完全不工作，键盘用户也拖不了，所以 ⋯ 菜单里另有上下移动，
 * 两者调同一个 move()。排序是**乐观更新**：先换本地顺序（拖动必须即时反馈），
 * 再调接口，失败就回滚 —— 不能让人对着一个假顺序继续操作。
 *
 * ## 删除为什么换成了 useConfirm
 *
 * 以前这一页自己写了一个 DeleteDialog。删歌单这种「不可撤销」的确认，
 * 全站只该有**一种**长相，所以统一到 confirm.tsx（2026-11-04 界面改版）。
 */
export default function PlaylistPage() {
  const { id } = useParams<{ id: string }>();
  const pid = Number(id);
  const navigate = useNavigate();
  const load = useCallback(() => api.playlists.get(pid), [pid]);
  const { data, error, loading, reload } = useAsync<PlaylistDetail>(load);
  const [density] = useDensity();
  const confirm = useConfirm();
  const toast = useToast();

  const playlist = data?.playlist;
  const songs = data?.songs ?? [];
  const isOwner = playlist?.is_owner ?? false;

  const [editing, setEditing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [order, setOrder] = useState<number[] | null>(null);

  // 服务端数据一变就交还控制权 —— reload() 之后界面必须是服务端的真相。
  useEffect(() => {
    setOrder(null);
  }, [data]);

  const rows = useMemo(() => {
    if (!order) return songs;
    const byId = new Map(songs.map((s) => [s.id, s]));
    return order.map((n) => byId.get(n)).filter((s): s is Song => s !== undefined);
  }, [order, songs]);

  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setErr(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setErr(messageOf(e));
      return false;
    }
  }

  /** 把第 from 首挪到第 to 位。拖拽与「上移 / 下移」共用这一份。 */
  function move(from: number, to: number) {
    if (to < 0 || to >= rows.length || from === to) return;
    const ids = rows.map((s) => s.id);
    const moved = ids[from];
    if (moved === undefined) return;
    ids.splice(from, 1);
    ids.splice(to, 0, moved);
    setOrder(ids);
    void run(async () => {
      await api.playlists.reorder(pid, ids);
      reload();
    }).then((ok) => {
      if (!ok) setOrder(null);
    });
  }

  async function removeSong(song: Song) {
    const ok = await run(async () => {
      await api.playlists.removeSong(pid, song.id);
      reload();
    });
    if (ok) toast('已移出歌单');
  }

  async function removePlaylist() {
    const ok = await confirm({
      title: '删除这个歌单？',
      body: (
        <>
          歌单里的曲目会一起从这个歌单里移除，
          <b className="font-medium text-ink">歌曲文件本身不受影响</b>。此操作不可撤销。
        </>
      ),
      confirmLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    const done = await run(() => api.playlists.remove(pid));
    if (done) navigate('/playlists');
  }

  if (error) {
    return (
      <Page>
        <ErrorNote message={error} />
      </Page>
    );
  }
  if (loading || !playlist) {
    return (
      <Page>
        <DetailSkeleton />
      </Page>
    );
  }

  return (
    <Page>
      <CollectionHeader
        title={playlist.name}
        backTo="/playlists"
        coverId={songs[0]?.id ?? null}
        fallbackLabel={playlist.name}
        meta={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {!isOwner && (
              <span className="rounded-full bg-surface px-2.5 py-1 text-micro text-ink-2">
                别人的歌单 · 只读
              </span>
            )}
            <span className="rounded-full bg-surface px-2.5 py-1 text-micro text-ink-3">
              {playlist.is_public ? '公开' : '私有'}
            </span>
            {playlist.description && <span>{playlist.description}</span>}
            <span>{songs.length} 首</span>
          </span>
        }
        actions={
          <>
            <PlayAllBar songs={rows} />
            {isOwner && (
              <>
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="h-9 rounded-full bg-surface px-4 text-nav text-ink-2 transition-colors hover:bg-surface-hover"
                >
                  编辑信息
                </button>
                <button
                  type="button"
                  onClick={() => void removePlaylist()}
                  className="h-9 rounded-full px-4 text-nav text-accent transition-colors hover:bg-accent-soft"
                >
                  删除歌单
                </button>
              </>
            )}
          </>
        }
      />

      {err && <p className="mb-4 rounded-md bg-accent-soft px-4 py-3 text-note text-accent">{err}</p>}

      {isOwner && songs.length > 1 && (
        <p className="mb-2.5 text-cap text-ink-4">
          拖动行可以调整顺序，也可以用每行 ⋯ 菜单里的「上移 / 下移」。
        </p>
      )}

      <SongTable
        songs={rows}
        density={density}
        onRemove={isOwner ? (s) => void removeSong(s) : undefined}
        onReorder={isOwner ? move : undefined}
      />

      {editing && (
        <EditDialog
          playlist={playlist}
          onClose={() => setEditing(false)}
          onDone={() => {
            setEditing(false);
            toast('歌单已更新');
            reload();
          }}
        />
      )}
    </Page>
  );
}

/**
 * 改名 / 改描述 / 改可见性。**三个字段一起发** —— 这张表就是「一次改完」，
 * 没必要学后端那样逐字段缺席即不动。
 */
function EditDialog({
  playlist,
  onClose,
  onDone,
}: {
  playlist: Playlist;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(playlist.name);
  const [description, setDescription] = useState(playlist.description ?? '');
  const [isPublic, setIsPublic] = useState(playlist.is_public);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const canSubmit = name.trim().length > 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const trimmed = description.trim();
      await api.playlists.update(playlist.id, {
        name: name.trim(),
        // 空描述发 **null 而不是空串**：后端的 null 落成 NULL，空串会存成 ''。
        description: trimmed === '' ? null : trimmed,
        is_public: isPublic,
      });
      onDone();
    } catch (e2) {
      setErr(messageOf(e2));
    } finally {
      setBusy(false);
    }
  }

  const INPUT =
    'h-9 w-full rounded-lg border-0 bg-surface px-3 text-nav text-ink outline-0 placeholder:text-ink-4';

  return (
    <Dialog title="编辑歌单" onClose={onClose}>
      <form onSubmit={submit} className="p-4">
        <div className="flex flex-col gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="歌单名"
            className={INPUT}
          />
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="描述（可留空）"
            className={INPUT}
          />
          <div className="flex rounded-full bg-surface p-0.5">
            {(
              [
                [false, '私有'],
                [true, '公开'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => setIsPublic(val)}
                className={[
                  'flex-1 rounded-full px-3 py-1.5 text-cap transition-colors',
                  isPublic === val ? 'bg-surface-press text-ink' : 'text-ink-3 hover:text-ink',
                ].join(' ')}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <p className="mt-2.5 text-micro leading-4 text-ink-4">
          {isPublic ? '所有人都能看到这个歌单，但仍然只有你能改。' : '只有你自己能看到这个歌单。'}
        </p>
        {err && <p className="mt-2.5 text-cap text-accent">{err}</p>}
        <div className="mt-4 flex gap-2">
          <button
            type="submit"
            disabled={!canSubmit || busy}
            className="h-9 rounded-full bg-accent-strong px-4 text-nav font-medium text-canvas transition-colors hover:brightness-95 disabled:opacity-40"
          >
            {busy ? '保存中…' : '保存'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full px-4 text-nav text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
          >
            取消
          </button>
        </div>
      </form>
    </Dialog>
  );
}
