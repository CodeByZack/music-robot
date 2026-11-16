import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import type { Playlist } from '@music-robot/core';
import { EmptyState } from '@/components/empty-state.tsx';
import { Page } from '@/components/page.tsx';
import { PageHeader } from '@/components/page-header.tsx';
import { GridSkeleton } from '@/components/skeleton.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useToast } from '@/components/toast.tsx';
import { ErrorNote, useAsync } from '@/lib/use-async.tsx';

/**
 * 歌单索引。
 *
 * ## 「收藏」为什么在这里
 *
 * 收藏不占侧栏了（2026-11-04 界面改版）：它本质就是「一个内置歌单」，
 * 放在歌单列表的第一个位置、跟别的歌单并排，比一个独立的导航项更符合心智。
 * 它是第一张卡，样式也不同（♥ 渐变 + 不能改名 / 删除）。
 */
export default function PlaylistsPage() {
  const load = useCallback(() => api.playlists.list(), []);
  const { data, error, loading, reload } = useAsync<{ items: Playlist[]; total: number }>(load);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await api.playlists.create(name.trim());
      toast("已新建歌单");
      setName('');
      reload();
    } catch (e2) {
      setErr(messageOf(e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page>
      <PageHeader
        title="歌单"
        subtitle={error ? '读取失败' : loading ? '读取中…' : `${data?.total ?? 0} 个`}
      />

      <form onSubmit={create} className="mb-5 flex gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="新建歌单，输入名字"
          className="h-9 max-w-[280px] flex-1 rounded-full border-0 bg-surface px-4 text-nav text-ink outline-0 placeholder:text-ink-4"
        />
        <button
          type="submit"
          disabled={busy || !name.trim()}
          className="h-9 rounded-full bg-accent-strong px-4 text-nav font-medium text-canvas transition-colors hover:brightness-95 disabled:opacity-40"
        >
          新建
        </button>
      </form>
      {err && <p className="mb-4 text-nav text-accent">{err}</p>}

      {error ? (
        <ErrorNote message={error} />
      ) : loading ? (
        <GridSkeleton count={6} />
      ) : (
        <div className="grid gap-x-4 gap-y-6 [grid-template-columns:repeat(auto-fill,minmax(144px,1fr))]">
          {/* 收藏：内置歌单，固定第一张 */}
          <Link to="/favorites" className="group min-w-0 rounded-lg">
            <div className="grid aspect-square w-full place-items-center rounded-lg bg-gradient-to-br from-[#3a3b44] to-[#1b1c20] text-4xl text-white/80">
              ♥
            </div>
            <div className="mt-2.5 overflow-hidden text-nav font-medium text-ellipsis whitespace-nowrap group-hover:text-ink">
              收藏
            </div>
            <div className="text-xs leading-5 text-ink-3">我喜欢的歌</div>
          </Link>

          {(data?.items ?? []).map((p) => (
            <Link key={p.id} to={`/playlists/${p.id}`} className="group min-w-0 rounded-lg">
              <div className="grid aspect-square w-full place-items-center rounded-lg bg-gradient-to-br from-white/[.07] to-white/[.02] text-3xl text-ink-4">
                ≡
              </div>
              <div className="mt-2.5 overflow-hidden text-nav font-medium text-ellipsis whitespace-nowrap group-hover:text-ink">
                {p.name}
              </div>
              <div className="overflow-hidden text-xs leading-5 text-ellipsis whitespace-nowrap text-ink-3">
                {/* 「公开 / 私有」是歌单自身的属性，「别人的」是相对我的关系，
                    两者一起决定我能不能改 —— 所以都要显示。 */}
                {p.is_public ? '公开' : '私有'}
                {!p.is_owner && ' · 别人的'}
                {p.description ? ` · ${p.description}` : ''}
              </div>
            </Link>
          ))}

          {(data?.items ?? []).length === 0 && (
            <EmptyState title="还没有歌单" hint="上面输入名字就能建一个。" />
          )}
        </div>
      )}
    </Page>
  );
}
