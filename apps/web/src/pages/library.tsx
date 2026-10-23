import { useCallback } from 'react';
import { Link } from 'react-router';
import type { Page, Song } from '@music-robot/core';
import SongTable from '@/components/song-table.tsx';
import { api } from '@/lib/client.ts';
import { useSession } from '@/lib/session.tsx';
import { ErrorNote, LoadingNote, useAsync } from '@/lib/use-async.tsx';

/**
 * 曲库列表。专辑列由 `SongTable` 提供 —— 后端在出口处补了 `album`（专辑名）。
 *
 * **搜索已经提到顶栏（全局）**，这一页不再自带搜索框。
 *
 * ## 空态是「首次使用」的入口
 *
 * 以前空态只有一句「这里还没有歌。」—— 新装的人看到这句话不知道下一步该干嘛：
 * 是等它自己出现？还是去点扫描？曲库根可能来自环境变量、也可能根本没配。
 * 所以空态直接把下一步写出来（2026-10-22，用户反馈「刚进来应该提示去设置曲库」）。
 */
export default function LibraryPage() {
  const load = useCallback(() => api.library.list({ page_size: 200 }), []);
  const { data, error, loading } = useAsync<Page<Song>>(load);
  const { user } = useSession();
  const isAdmin = user?.role === 'admin';

  return (
    <div className="flex-1 overflow-auto px-5 pt-1.5 pb-32 max-[1024px]:px-4 max-[640px]:px-3">
      <div className="flex items-end gap-4 pt-2.5 pb-5 max-[640px]:flex-wrap">
        <div>
          <h1 className="text-2xl leading-8 font-semibold tracking-[-.2px] max-[640px]:text-xl">
            音乐库
          </h1>
          <div className="mt-1 text-nav text-ink-3">
            {error ? '读取失败' : loading ? '读取中…' : `共 ${data?.total ?? 0} 首`}
          </div>
        </div>
      </div>

      {error ? (
        <ErrorNote message={error} hint={<>检查后端是否在 <code>127.0.0.1:8080</code>。</>} />
      ) : loading ? (
        <LoadingNote />
      ) : (data?.total ?? 0) === 0 ? (
        <EmptyLibrary isAdmin={isAdmin} />
      ) : (
        <SongTable songs={data?.items ?? []} />
      )}
    </div>
  );
}

/**
 * 曲库为空时的指路牌。
 *
 * 只写「下一步做什么」，不复述「为什么空」—— 用户此刻只想知道怎么让它有歌。
 * 管理员和普通用户看到的不一样：普通用户改不了库根，告诉他去设置只会白跑一趟。
 */
function EmptyLibrary({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="mx-auto mt-10 max-w-[460px] rounded-xl bg-surface px-6 py-8 text-center">
      <p className="text-section font-medium text-ink">曲库还是空的</p>

      {isAdmin ? (
        <>
          <p className="mt-3 text-nav leading-6 text-ink-3">
            先去「设置 → 音乐库」确认库根指向你的音乐目录，
            回来点一次「开始扫描」，歌曲就会出现在这里。
          </p>
          <Link
            to="/settings"
            className="mt-5 inline-flex h-9 items-center rounded-full bg-accent px-5 text-note font-medium text-white transition-colors hover:brightness-110"
          >
            去设置曲库
          </Link>
        </>
      ) : (
        <p className="mt-3 text-nav leading-6 text-ink-3">
          还没有人往这个曲库里放歌。等管理员添加音乐后就会出现在这里。
        </p>
      )}
    </div>
  );
}
