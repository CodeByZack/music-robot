import { useState, type ReactNode } from 'react';
import type { Job, ScrapePluginInfo, Song } from '@music-robot/core';
import { Page } from '@/components/page.tsx';
import { PageHeader, SectionHeader } from '@/components/page-header.tsx';
import { CollectionHeader } from '@/components/collection-header.tsx';
import SongTable from '@/components/song-table.tsx';
import { PlayAllBar } from '@/components/play-all.tsx';
import Cover from '@/components/cover.tsx';
import { FormatBadge } from '@/components/format-badge.tsx';
import { EmptyState } from '@/components/empty-state.tsx';
import { DetailSkeleton, GridSkeleton, ListSkeleton } from '@/components/skeleton.tsx';
import { Stat } from '@/components/stat.tsx';
import { MenuButton } from '@/components/menu.tsx';
import { AddToPlaylistDialog } from '@/components/add-to-playlist-dialog.tsx';
import { useToast } from '@/components/toast.tsx';
import {
  Panel,
  PanelAlert,
  PanelButton,
  PanelRow,
  PanelState,
  TableHead,
  TableRow,
  Tag,
} from '@/components/panel.tsx';
import { Toggle } from '@/components/toggle.tsx';
import { PluginChips } from '@/components/plugin-chips.tsx';
import { Progress } from '@/components/job-progress.tsx';

/** 组件目录：主页面 + 设置页两套。渲染真组件，只读。 */

function fakeSong(i: number, patch: Partial<Song> = {}): Song {
  return {
    id: -1000 - i,
    album_id: null,
    title: '示例歌曲 ' + i,
    artists: '示例歌手',
    album_artist: null,
    year: 2024,
    genres: '流行',
    track: i,
    disc: 1,
    duration_ms: 240000 + i * 1000,
    bitrate_bps: 320000,
    format: 'mp3',
    file_size: 8000000,
    scrape_status: 'done',
    album: '示例专辑',
    ...patch,
  } as Song;
}

const SONGS: Song[] = [
  fakeSong(1, { title: '七里香', artists: '周杰伦', album: '七里香', format: 'flac', bitrate_bps: 1044000 }),
  fakeSong(2, { title: '消愁', artists: '毛不易', album: '平凡的一天' }),
  fakeSong(3, { title: '黄昏', artists: '周传雄', album: '忘记你我做不到' }),
];

const FAKE_JOB: Job = {
  batch_id: 'demo',
  kind: 'scan',
  status: 'running',
  started_at: Date.now(),
  finished_at: null,
  total: 84,
  done: 62,
  failed: 1,
  skipped: 3,
  message: null,
};

/** 插件清单的形状（ScrapePluginInfo）字段多，演示只填必要项。 */
function plug(file: string, name: string, enabled: boolean, capabilities: string[]): ScrapePluginInfo {
  return {
    file,
    name,
    enabled,
    capabilities,
    path: '/plugins/' + file,
    protocol: 1,
    kind: 'scraper' as const,
    timeout_ms: 8000,
    max_concurrency: 2,
  };
}

function Block({ title, file, children }: { title: string; file: string; children?: ReactNode }) {
  return (
    <section className="mb-8">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3">
        <h3 className="text-nav font-medium text-ink">{title}</h3>
        <code className="font-mono text-cap text-ink-4">{file}</code>
      </div>
      {children && <div className="rounded-xl border border-line-weak p-4">{children}</div>}
    </section>
  );
}

function MainPages() {
  const toast = useToast();
  const [addOpen, setAddOpen] = useState(false);

  return (
    <>
      <Block title="1 · Page 页面骨架" file="components/page.tsx">
        <p className="text-cap text-ink-4">本页即示例：左右 24px、底部 128px（给播放条）。</p>
      </Block>

      <Block title="2 · PageHeader 列表页标题" file="components/page-header.tsx">
        <PageHeader
          title="音乐库"
          subtitle="84 首 · 12 张专辑 · 6 位歌手"
          actions={<button className="h-9 rounded-full bg-accent-strong px-4 text-nav font-medium text-canvas">播放全部</button>}
        />
        <div className="mt-4 border-t border-line-weak pt-4">
          <PageHeader title="带返回" back={{ to: '/library', label: '音乐库' }} subtitle="back 只在有明确上级时用" />
        </div>
      </Block>

      <Block title="3 · CollectionHeader 详情页头图" file="components/collection-header.tsx">
        <CollectionHeader
          title="七里香"
          subtitle="周杰伦"
          meta="2004 · 10 首 · 42:31"
          actions={<PlayAllBar songs={SONGS} />}
          coverId={null}
          backTo="/albums"
          fallbackLabel="专辑"
        />
      </Block>

      <Block title="4 · SectionHeader 页内分区" file="components/page-header.tsx">
        <SectionHeader title="最近添加" action={<span className="text-cap text-ink-4">查看全部</span>} />
        <div className="h-10" />
        <SectionHeader title="常听" action={<span className="text-cap text-ink-4">本周</span>} />
      </Block>

      <Block title="5 · SongTable 曲目表" file="components/song-table.tsx">
        <SongTable songs={SONGS} showIndex />
      </Block>

      <Block title="6 · SongTable 变体" file="components/song-table.tsx">
        <SongTable songs={SONGS} showAlbum={false} showCover density="compact" />
      </Block>

      <Block title="7 · PlayAllBar 播放全部" file="components/play-all.tsx">
        <PlayAllBar songs={SONGS}>
          <span className="text-cap text-ink-4">共 3 首</span>
        </PlayAllBar>
      </Block>

      <Block title="8 · Stat 数字卡" file="components/stat.tsx">
        <p className="mb-3 text-cap text-ink-4">首页 bare</p>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <Stat label="播放次数" value="159" unit="次" />
          <Stat label="累计收听" value="5 小时 59 分" />
          <Stat label="听过的歌" value="63" unit="首" />
          <Stat label="听歌天数" value="10" unit="天" />
        </div>
        <p className="mt-6 mb-3 text-cap text-ink-4">统计页 tile</p>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <Stat variant="tile" label="播放次数" value="159" unit="次" />
          <Stat variant="tile" label="累计收听" value="5 小时 59 分" hint="只含已上报时长的播放" />
          <Stat variant="tile" label="听过的歌" value="63" unit="首" />
          <Stat variant="tile" label="有播放的天数" value="10" unit="天" />
        </div>
      </Block>

      <Block title="9 · Cover 封面" file="components/cover.tsx">
        <div className="flex items-end gap-4">
          <Cover id={-1} className="size-20" />
          <Cover id={-2} className="size-14" rounded="rounded-full" />
          <Cover id={-3} className="size-10" />
        </div>
        <p className="mt-2 text-cap text-ink-4">普通 · 圆形（歌手）· 缩略图（表格行）</p>
      </Block>

      <Block title="10 · FormatBadge 格式徽标" file="components/format-badge.tsx">
        <div className="flex flex-wrap items-center gap-3">
          <FormatBadge format="mp3" bitrate={320000} />
          <FormatBadge format="flac" bitrate={1044000} />
          <FormatBadge format="wav" bitrate={null} />
        </div>
      </Block>

      <Block title="11 · MenuButton ⋯ 菜单 + 它打开的弹窗" file="components/menu.tsx · add-to-playlist-dialog.tsx">
        <div className="flex items-center gap-4">
          <MenuButton
            title="示例菜单"
            triggerClass="flex h-9 items-center gap-2 rounded-full bg-surface px-4 text-nav text-ink-2 hover:bg-surface-hover"
            items={[
              { label: '下一首播放', onClick: () => toast('已插到下一首') },
              { label: '添加到歌单', onClick: () => setAddOpen(true) },
              { label: '标记有问题', onClick: () => toast('打开问题标记') },
            ]}
          >
            <span>点我开菜单</span>
          </MenuButton>
          <span className="text-cap text-ink-4">菜单只是触发器；「添加到歌单」再由它打开弹窗。</span>
        </div>
      </Block>

      {addOpen && <AddToPlaylistDialog song={SONGS[0]!} onClose={() => setAddOpen(false)} />}

      <Block title="12 · EmptyState 空状态" file="components/empty-state.tsx">
        <EmptyState
          title="歌单还是空的"
          hint="在音乐库点任意一首的 ⋯ →「添加到歌单」。"
          action={{ label: '去音乐库', to: '/library' }}
        />
      </Block>

      <Block title="13 · Skeleton 加载占位" file="components/skeleton.tsx">
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <p className="mb-2 text-cap text-ink-4">ListSkeleton</p>
            <ListSkeleton rows={3} />
          </div>
          <div>
            <p className="mb-2 text-cap text-ink-4">GridSkeleton</p>
            <GridSkeleton count={3} />
          </div>
        </div>
        <div className="mt-5">
          <p className="mb-2 text-cap text-ink-4">DetailSkeleton</p>
          <DetailSkeleton />
        </div>
      </Block>
    </>
  );
}

function SettingsPages() {
  const [on, setOn] = useState(true);
  const checked = ['netease'];

  return (
    <>
      <Block title="1 · Panel 卡片" file="components/panel.tsx">
        <Panel
          title="曲库路径"
          hint="只读文件，不改内容：新进来的歌一律先算「待刮削」。"
          actions={<PanelButton>开始扫描</PanelButton>}
        >
          <p className="text-note text-ink-3">设置页的每一块都是 Panel：标题 + 一句说明 + 右侧动作 + 内容。</p>
        </Panel>
      </Block>

      <Block title="2 · PanelRow 设置行" file="components/panel.tsx">
        <Panel>
          <PanelRow label="写入文件标签" hint="关掉就只改数据库，不动磁盘上的文件">
            <Toggle checked={on} onChange={setOn} label="写入文件标签" />
          </PanelRow>
          <PanelRow label="刮削失败时重试" hint="每首歌最多重试两次">
            <Toggle checked={false} onChange={() => {}} label="失败重试" />
          </PanelRow>
        </Panel>
      </Block>

      <Block title="3 · PanelButton / PanelAlert / PanelState" file="components/panel.tsx">
        <div className="flex flex-wrap items-center gap-3">
          <PanelButton>普通按钮</PanelButton>
          <PanelButton disabled>禁用</PanelButton>
        </div>
        <div className="mt-4">
          <PanelAlert>曲库根不存在：/Volumes/外接盘/Music</PanelAlert>
        </div>
        <div className="mt-2">
          <PanelState>还没有扫描过 —— 点右上角「开始扫描」。</PanelState>
        </div>
        <div className="mt-2">
          <PanelState tone="bad">读取失败：数据库被锁定</PanelState>
        </div>
      </Block>

      <Block title="4 · Tag 徽标（三档）" file="components/panel.tsx">
        <div className="flex flex-wrap items-center gap-3">
          <Tag tone="ok">已启用</Tag>
          <Tag tone="accent">待确认</Tag>
          <Tag>已停用</Tag>
        </div>
      </Block>

      <Block title="5 · TableHead / TableRow 设置里的表" file="components/panel.tsx">
        <p className="mb-4 text-cap text-ink-4">
          问题标记、用户管理都用这一套（主列 flex-1、次列定宽、末尾右对齐、line-weak 分割）。
          歌曲请求**不用** —— 它的行有两行文字 + 进度条 + 展开的编辑器和候选卡，不是单行表。
        </p>
        <Panel>
          <TableHead>
            <span className="w-[120px]">时间</span>
            <span className="flex-1">内容</span>
            <span className="w-[80px] text-right">状态</span>
          </TableHead>
          <TableRow>
            <span className="w-[120px] text-cap text-ink-4">2 分钟前</span>
            <span className="min-w-0 flex-1 truncate text-nav text-ink-2">华夏传说 - 凤凰传奇</span>
            <span className="w-[80px] text-right">
              <Tag tone="ok">成功</Tag>
            </span>
          </TableRow>
          <TableRow>
            <span className="w-[120px] text-cap text-ink-4">3 分钟前</span>
            <span className="min-w-0 flex-1 truncate text-nav text-ink-2">东北民谣 - 毛不易</span>
            <span className="w-[80px] text-right">
              <Tag>跳过</Tag>
            </span>
          </TableRow>
        </Panel>
      </Block>

      <Block title="6 · PluginChips 插件开关" file="components/plugin-chips.tsx">
        <div className="flex flex-wrap items-center gap-2">
          <PluginChips
            plugins={[
              plug('netease.js', 'netease', checked.includes('netease'), ['search']),
              plug('qq.js', 'qq', checked.includes('qq'), ['search']),
              plug('yt-dlp.js', 'yt-dlp', false, ['download']),
            ]}
            onChanged={() => {}}
          />
        </div>
        <p className="mt-3 text-cap text-ink-4">刮削页与歌曲请求页共用；点一下开关（示例不会真改）。</p>
      </Block>

      <Block title="7 · Progress 任务进度" file="components/job-progress.tsx">
        <Progress job={FAKE_JOB} />
      </Block>

      <Block title="8 · 设置左栏导航" file="pages/settings.tsx（页面私有）">
        <p className="text-cap text-ink-4">
          6 个分节固定顺序：音乐库管理 / 刮削管理 / 歌曲请求 / 问题标记 / 用户管理 / 统计。它不是复用组件（只在设置页出现），
          所以不单独抽出 —— 你正看到的设置页左栏就是它。
        </p>
      </Block>
    </>
  );
}

export function ComponentsGuidePage() {
  const [tab, setTab] = useState<'main' | 'settings'>('main');

  return (
    <Page>
      <PageHeader title="通用组件" subtitle="主页面 13 块 · 设置页 8 块，全部是真组件" />

      <div className="mb-6 flex gap-2">
        {(
          [
            ['main', '主页面'],
            ['settings', '设置页'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={[
              'h-9 rounded-full px-4 text-nav transition-colors',
              tab === id ? 'bg-surface text-ink' : 'text-ink-3 hover:bg-surface-hover hover:text-ink',
            ].join(' ')}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'main' ? <MainPages /> : <SettingsPages />}
    </Page>
  );
}
