import { Navigate, Route, Routes, useLocation } from 'react-router';
import PlayerBar from '@/components/player-bar.tsx';
import { Shell } from '@/components/shell.tsx';
import AlbumPage from '@/pages/album.tsx';
import AlbumsPage from '@/pages/albums.tsx';
import CandidateReviewPage from '@/pages/candidate-review.tsx';
import ArtistPage from '@/pages/artist.tsx';
import ArtistsPage from '@/pages/artists.tsx';
import FavoritesPage from '@/pages/favorites.tsx';
import HomePage from '@/pages/home.tsx';
import LibraryPage from '@/pages/library.tsx';
import LoginPage from '@/pages/login.tsx';
import NowPage from '@/pages/now.tsx';
import PlaylistPage from '@/pages/playlist.tsx';
import PlaylistsPage from '@/pages/playlists.tsx';
import SearchPage from '@/pages/search.tsx';
import SettingsPage from '@/pages/settings.tsx';
import StatsPage from '@/pages/stats.tsx';
import { ComponentsGuidePage } from '@/pages/components-guide.tsx';
import TagEditPage from '@/pages/tag-edit.tsx';
import { ConfirmProvider } from '@/components/confirm.tsx';
import { ToastProvider } from '@/components/toast.tsx';
import { PlayerProvider } from '@/lib/player.tsx';
import { SessionProvider, useSession } from '@/lib/session.tsx';

/** 播放页自带一整套控件，底部悬浮条在那儿是重复的（原型同此处理）。 */
function PlayerBarOrNothing() {
  const { pathname } = useLocation();
  return pathname === '/now' ? null : <PlayerBar />;
}

function Gate() {
  const { user, ready } = useSession();
  const location = useLocation();
  // 一级路径 = 「哪一页」。/albums/12 与 /albums/13 是同一页的不同数据，不该重挂。
  const pageKey = '/' + (location.pathname.split('/')[1] ?? '');

  // 没问完 /auth/me 之前先别渲染 —— 否则刷新页面会闪一下登录页
  if (!ready) {
    return <div className="grid h-full place-items-center text-nav text-ink-4">载入中…</div>;
  }
  if (!user) return <LoginPage />;

  return (
    <PlayerProvider>
      <Shell>
        {/* 页面切换淡入。**只动透明度**：带 transform 的祖先会把 fixed 浮层定位搞坏。
            key 取**一级路径**而不是完整 pathname：/settings/library 与 /settings/stats 是
            同一页的不同分节，按完整路径变化就会整页重挂 —— 表现为切分节时「闪一下」
            （全屏浮层的入场动画重放一遍，数据也全部重新拉）。 */}
        <div key={pageKey} className="anim-page flex min-h-0 flex-1 flex-col">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/albums" element={<AlbumsPage />} />
          <Route path="/albums/:id" element={<AlbumPage />} />
          <Route path="/artists" element={<ArtistsPage />} />
          <Route path="/artists/:name" element={<ArtistPage />} />
          <Route path="/playlists" element={<PlaylistsPage />} />
          <Route path="/playlists/:id" element={<PlaylistPage />} />
          <Route path="/favorites" element={<FavoritesPage />} />
          <Route path="/stats" element={<StatsPage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/songs/:id/edit" element={<TagEditPage />} />
          {/* 入库前确认：看清候选文件的真实标签再点头 */}
          <Route path="/candidates/:id" element={<CandidateReviewPage />} />
          <Route path="/now" element={<NowPage />} />
          {/* 点歌请求与用户管理**不是路由** —— 它们是 /settings 里的两个分节 */}
          {/* 分节也是路由：/settings/scrape 可深链、可刷新、可分享。
              **必须是同一条路由的可选参数**，不能拆成 /settings 与 /settings/:section 两条：
              两条路由匹配到不同的 route 对象，React 会整页卸载重挂，于是每次切分节
              都重放一遍全屏浮层的入场动画（= 闪一下）。 */}
          <Route path="/settings/:section?" element={<SettingsPage />} />
          {/* 组件目录：只给开发用（生产构建里这行会被摇掉） */}
          {import.meta.env.DEV && <Route path="/components" element={<ComponentsGuidePage />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </div>
        <PlayerBarOrNothing />
      </Shell>
    </PlayerProvider>
  );
}

export default function App() {
  return (
    <SessionProvider>
      <ToastProvider>
        <ConfirmProvider>
          <Gate />
        </ConfirmProvider>
      </ToastProvider>
    </SessionProvider>
  );
}
