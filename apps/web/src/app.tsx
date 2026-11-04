import { Navigate, Route, Routes, useLocation } from 'react-router';
import PlayerBar from '@/components/player-bar.tsx';
import { Shell } from '@/components/shell.tsx';
import AlbumPage from '@/pages/album.tsx';
import AlbumsPage from '@/pages/albums.tsx';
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

  // 没问完 /auth/me 之前先别渲染 —— 否则刷新页面会闪一下登录页
  if (!ready) {
    return <div className="grid h-full place-items-center text-nav text-ink-4">载入中…</div>;
  }
  if (!user) return <LoginPage />;

  return (
    <PlayerProvider>
      <Shell>
        {/* 页面切换淡入。**只动透明度**：带 transform 的祖先会把 fixed 浮层定位搞坏。 */}
        <div key={location.pathname} className="anim-page flex min-h-0 flex-1 flex-col">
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
          <Route path="/now" element={<NowPage />} />
          {/* 点歌请求与用户管理**不是路由** —— 它们是 /settings 里的两个分节 */}
          <Route path="/settings" element={<SettingsPage />} />
          {/* 分节也是路由：/settings/stats 可深链、可刷新、可分享。 */}
          <Route path="/settings/:section" element={<SettingsPage />} />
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
