import { useRouter } from 'expo-router';
import { ListPlus } from 'lucide-react-native';
import type { Song } from '@music-robot/core';
import { ActionSheet, type ActionItem } from '@/components/ActionSheet';
import { useApi } from '@/lib/session';
import { useQuery } from '@/lib/queries';
import { useToast } from '@/components/Toast';
import { useTheme } from '@/lib/theme-mode';

/** 歌曲 ⋯ / 播放器「更多」里的「添加到歌单」二级弹层。 */
export function AddToPlaylistSheet({
  song,
  onClose,
}: {
  song: Song | null;
  onClose: () => void;
}) {
  const api = useApi();
  const router = useRouter();
  const toast = useToast();
  const { colors } = useTheme();
  const { data } = useQuery('add-to-playlist', () => api.playlists.list());

  const items: ActionItem[] = (data?.items ?? []).map((playlist) => ({
    label: playlist.name,
    icon: <ListPlus size={20} color={colors.muted} strokeWidth={1.8} />,
    onPress: () => {
      if (!song) return;
      void api.playlists
        .addSong(playlist.id, song.id)
        .then(() => toast('已加入「' + playlist.name + '」'))
        .catch(() => toast('没加进去，稍后再试'));
    },
  }));

  if (items.length === 0) {
    items.push({
      label: '还没有歌单，去新建',
      icon: <ListPlus size={20} color={colors.muted} strokeWidth={1.8} />,
      onPress: () => router.push('/playlists'),
    });
  }

  return (
    <ActionSheet
      visible={!!song}
      title="添加到歌单"
      subtitle={song?.title ?? undefined}
      items={items}
      onClose={onClose}
    />
  );
}
