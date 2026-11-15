import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FetchCandidate,
  FetchProgress,
  RequestStatus,
  Song,
  SongRequest,
} from '@music-robot/core';
import { Panel, PanelState, Tag } from '@/components/panel.tsx';
import { RequestSongDialog } from '@/components/request-dialog.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf, useSession } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 设置 → 点歌请求（**是设置页的一个分节，不是独立页面**）。
 *
 * 用户 2026-10-02 要求并入设置页。理由也成立：它是「偶尔来一下」的管理动作，
 * 和「音乐库 / 播放 / 账号」同一层级，单独占一个全屏页面反而过重。
 * 需求侧入口仍在**搜索页**（搜不到 → 「请求这首歌」）。
 *
 * 权限（后端 `routes::requests` 强制）：普通用户无论带什么 query 都只看得到
 * **自己提交的**；`?status=` 这种全量筛选是管理端能力，普通用户调会 403 ——
 * 所以状态筛选只对 admin 显示。
 *
 * 2026-11-05 晚：这一节整个只有一块面板，面板标题和页面标题都是「点歌请求」。
 * 去掉面板标题，改成**工具条**：左边筛状态、右边「点一首」，下面是列表。
 */
const FILTERS: { id: 'all' | RequestStatus; label: string }[] = [
  // ⚠️ `pending` 是后端四个状态之一（新请求的初始值，`pending → processing` 是状态机的
  // 起点），**不是**可以省掉的一档。标签写「已收到」而不是后端注释里的「待处理」：
  // 「待处理」读起来像积压的任务，它的实际语义是「收到了、还没开始」——
  // 用户 2026-10-02 就是被这个词绊住的（以为没有这个状态）。
  { id: 'pending', label: '待处理' },
  { id: 'done', label: '已添加' },
  { id: 'rejected', label: '已拒绝' },
  { id: 'all', label: '全部' },
];

export function RequestsSection() {
  const { user } = useSession();
  const isAdmin = user?.role === 'admin';
  // 默认落在**待处理**：这一页是收件箱，打开就该看见要动手的东西
  const [filter, setFilter] = useState<'all' | RequestStatus>('pending');
  const [mineOnly, setMineOnly] = useState(false);
  const [composing, setComposing] = useState(false);

  const load = useCallback(
    () =>
      api.requests.list({
        ...(filter === 'all' || !isAdmin ? {} : { status: filter }),
        ...(mineOnly ? { mine: 1 as const } : {}),
      }),
    [filter, mineOnly, isAdmin],
  );
  const { data, error, loading, reload } = useAsync(load, [filter, mineOnly]);

  // 当前展开的就地操作（一次只开一条 —— 同时开两个输入框很难看）
  const [action, setAction] = useState<{
    id: number;
    kind: 'reject' | 'link' | 'edit';
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();

  /** 所有动作走这里：报错就地显示，成功 toast 一句，然后重拉（状态与票数都会变）。 */
  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      toast(done);
      setAction(null);
      reload();
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  // ── 自动获取（provider 下载 → 待确认）────────────────────────────────
  //
  // 触发是异步的：后端立刻返回 started，下载完才落一条候选。所以前端轮询，
  // 最多 90 秒（B 站一条 ~50 秒，留足余量）。
  const [fetching, setFetching] = useState<number | null>(null);
  /** 我点过「搜索下载」的请求：完成后弹一句 toast（别处触发的就不打扰）。 */
  const watchRef = useRef<Set<number>>(new Set());
  /** 正在跑的下载进度（按请求 id）：后端给一句话，前端只显示。 */
  const [progress, setProgress] = useState<Record<number, FetchProgress>>({});
  // 自动模式（默认关）：新请求一到就后台搜/下，人只在最后确认。
  const [autoFetch, setAutoFetch] = useState<boolean | null>(null);
  const [candidates, setCandidates] = useState<Record<number, FetchCandidate>>({});

  /** 保存改后的歌曲信息（补歌手等）。旧候选会被后端作废。 */
  async function saveMeta(id: number, meta: { title: string; artist: string; album: string; note: string }) {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.requests.updateMeta(id, {
        title: meta.title.trim(),
        ...(meta.artist.trim() ? { artist: meta.artist.trim() } : {}),
        ...(meta.album.trim() ? { album: meta.album.trim() } : {}),
        ...(meta.note.trim() ? { note: meta.note.trim() } : {}),
      });
      toast(
        r.dropped_candidates > 0
          ? '已保存，旧候选作废了，重新搜索吧'
          : '已保存，重新搜索吧',
      );
      setAction(null);
      setCandidates((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      reload();
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function startFetch(requestId: number) {
    setFetching(requestId);
    try {
      await api.requests.fetch(requestId);
      toast('已开始搜索下载，完成后会出现在这里');
      // **不在这里轮询**：进度和候选统一由上面那个 effect 每 1.5 秒拉一次。
      // 在这里再开一套循环的话，切页面回来就断（实测进度条就是这么卡住的）。
      watchRef.current.add(requestId);
      reload();
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setFetching(null);
    }
  }

  async function approve(candidateId: number) {
    setBusy(true);
    try {
      const res = await api.candidates.approve(candidateId);
      toast(res.song_id ? `已入库（歌曲 #${res.song_id}）` : '已入库');
      setCandidates({});
      reload();
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function rejectCandidate(candidateId: number) {
    setBusy(true);
    try {
      await api.candidates.reject(candidateId);
      toast('已丢弃这条候选');
      setCandidates({});
      reload();
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  const items = data?.items ?? [];

  // 进页面 / 列表刷新时，把**已经存在的待确认候选**捞回来 —— 否则刷新一下
  // 「等你确认」的那张卡就消失了，文件还躺在 staging 里没人认领。
  const pendingIds = items
    .filter((r) => r.status === 'pending')
    .map((r) => r.id)
    .join(',');
  useEffect(() => {
    if (!isAdmin) return;
    void api.requests
      .autoFetch()
      .then((r) => setAutoFetch(r.enabled))
      .catch(() => setAutoFetch(false));
  }, [isAdmin]);

  // 待处理请求的**持续轮询**：进度和候选都在这里刷新。
  //
  // 为什么放在 effect 里而不是「点搜索下载的那个函数里」：
  // * 切到别的设置分节再回来，组件会重新挂载，函数里的 while 循环早没了 ——
  //   于是进度条永远停在最后一次看到的那一帧（实测就是这么丢的）；
  // * 自动获取是后端自己发起的，前端根本没调 startFetch，也需要能看见进度。
  useEffect(() => {
    if (!isAdmin || pendingIds === '') return;
    let alive = true;
    const ids = pendingIds.split(',').map(Number);

    async function tick() {
      for (const id of ids) {
        if (!alive) return;
        const [p, res] = await Promise.all([
          api.requests.fetchProgress(id).catch(() => null),
          api.requests.candidates(id).catch(() => null),
        ]);
        if (!alive) return;
        setProgress((prev) => {
          const next = { ...prev };
          if (p && !p.done) next[id] = p;
          else delete next[id];
          return next;
        });
        const review = res?.items.find((c) => c.status === 'review');
        if (review) {
          setCandidates((prev) => (prev[id]?.id === review.id ? prev : { ...prev, [id]: review }));
          if (watchRef.current.delete(id)) toast('下载完成，等你确认');
        } else if (p?.stage === 'failed') {
          if (watchRef.current.delete(id)) toast('获取失败，看看卡片里的原因');
        }
      }
    }

    void tick();
    const timer = window.setInterval(() => void tick(), 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [pendingIds, isAdmin]);

  return (
    <>
      <Panel>
        {/* 工具条：筛选在左、主操作在右。放面板里而不是面板标题上 —— 这一节没有标题。 */}
        <div className="flex flex-wrap items-center gap-2 border-b border-line-weak py-3">
          {/* 状态筛选对普通用户无意义（后端只给他自己的、且拒绝全量筛选） */}
          {isAdmin && (
            <div className="flex flex-wrap gap-1">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  className={[
                    'rounded-full px-3 py-1.5 text-cap transition-colors',
                    filter === f.id
                      ? 'bg-surface text-ink'
                      : 'text-ink-3 hover:bg-surface-hover hover:text-ink',
                  ].join(' ')}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
          {/* 「只看我的」是**范围**不是状态，所以不做成状态筛选之一，而是独立一颗开关标签，
              放同一行 —— 以前它单独占一整行（PanelRow），白吃 60px 高度。 */}
          {isAdmin && (
            <button
              type="button"
              onClick={() => setMineOnly((v) => !v)}
              aria-pressed={mineOnly}
              title={
                mineOnly ? '只显示你自己提交的请求' : '显示所有人提交的请求，按想要的人数排序'
              }
              className={[
                'rounded-full border px-3 py-1.5 text-cap transition-colors',
                mineOnly
                  ? 'border-line bg-surface text-ink'
                  : 'border-transparent text-ink-3 hover:bg-surface-hover hover:text-ink',
              ].join(' ')}
            >
              只看我的
            </button>
          )}
          {isAdmin && autoFetch !== null && (
            <button
              type="button"
              onClick={() => {
                const next = !autoFetch;
                setAutoFetch(next);
                void api.requests
                  .setAutoFetch(next)
                  .then(() => toast(next ? '新请求会自动搜索下载' : '已关闭自动获取'))
                  .catch((e) => {
                    setAutoFetch(!next);
                    toast(messageOf(e));
                  });
              }}
              aria-pressed={autoFetch}
              title="新请求一到就自动搜索下载，下完停在「待确认」等你点头"
              className={[
                'rounded-full border px-3 py-1.5 text-cap transition-colors',
                autoFetch
                  ? 'border-line bg-surface text-ink'
                  : 'border-transparent text-ink-3 hover:bg-surface-hover hover:text-ink',
              ].join(' ')}
            >
              自动获取
            </button>
          )}
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => setComposing(true)}
            className="h-9 shrink-0 rounded-full bg-accent px-4 text-nav font-medium text-white transition-colors hover:brightness-110"
          >
            点一首
          </button>
        </div>

        {err && <p className="py-3 text-note text-accent">{err}</p>}

        {/* 下载源（provider 插件）只在这一页管：它服务于「搜索下载」，
            和刮削插件是两条完全不同的线。 */}
        {isAdmin && <ProviderPlugins />}

        {error ? (
          <PanelState tone="bad">{error}</PanelState>
        ) : loading ? (
          <PanelState>读取中…</PanelState>
        ) : items.length === 0 ? (
          /* 空状态写得具体点：区分「这一档是空的」与「压根没人点过」，
             否则用户会以为筛选坏了。 */
          <div className="flex flex-col items-center gap-3 py-12">
            <p className="text-note text-ink-3">
              {filter === 'all' && !mineOnly
                ? isAdmin
                  ? '还没有人点歌。'
                  : '你还没有提交过点歌请求。'
                : filter === 'pending'
                  ? '没有待处理的请求 —— 都清完了。'
                  : mineOnly
                    ? '你没有符合这一档的请求。'
                    : '这一档里没有请求。'}
            </p>
            {filter === 'pending' && (
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="rounded-full px-3 py-1.5 text-cap text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
              >
                看看全部请求
              </button>
            )}
          </div>
        ) : (
          <>
            {items.map((r) => (
            <RequestRow
              key={r.id}
              req={r}
              isAdmin={isAdmin}
              busy={busy}
              action={action?.id === r.id ? action.kind : null}
              onSaveMeta={(meta) => void saveMeta(r.id, meta)}
              onAction={(kind) => setAction({ id: r.id, kind })}
              onCancel={() => setAction(null)}
              onReject={(reason) =>
                run(
                  () => api.requests.update(r.id, { status: 'rejected', reject_reason: reason }),
                  '已拒绝这条请求',
                )
              }
              onLink={(songId) => run(() => api.requests.link(r.id, songId), '已关联到曲库里的歌')}
              onFetch={() => void startFetch(r.id)}
              fetching={fetching === r.id}
              progress={progress[r.id] ?? null}
              candidate={candidates[r.id] ?? null}
              onApprove={(candidateId) => void approve(candidateId)}
              onRejectCandidate={(candidateId) => void rejectCandidate(candidateId)}
              showStatus={filter === 'all' || mineOnly}
            />
            ))}
          </>
        )}
      </Panel>

      {composing && (
        <RequestSongDialog
          onClose={() => setComposing(false)}
          // 提交后刷新 + 切到「待处理」：新建的请求一定落在那一档，让用户看得见它
          onDone={() => {
            reload();
            if (isAdmin) setFilter('pending');
          }}
        />
      )}
    </>
  );
}

/**
 * 下载源（provider 插件）。
 *
 * 为什么放在「歌曲请求」页而不是「刮削管理」：它只服务于「搜索下载」这一件事 ——
 * 刮削插件负责**补元数据**，provider 负责**把音频下回来**。两条线放在一个列表里，
 * 人会以为换个 provider 就能补标签（用户 2026-11-14 明确要求分开）。
 *
 * 交互沿用刮削页那套标签按钮（点了就开关），开关是**后端行为**（落库 + 下次构建生效）。
 */
function ProviderPlugins() {
  const load = useCallback(() => api.plugins.list(), []);
  const { data, reload } = useAsync(load, []);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();

  const providers = (data?.plugins ?? []).filter((p) => p.kind === 'provider');

  async function toggle(file: string, enabled: boolean) {
    setBusy(file);
    try {
      await api.plugins.setEnabled(file, enabled);
      toast(enabled ? '已启用 ' + file : '已停用 ' + file);
      reload();
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  async function reloadPlugins() {
    setBusy('__reload__');
    try {
      await api.plugins.reload();
      toast('已重新扫描插件目录');
      reload();
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line-weak pt-3">
      <span className="text-cap text-ink-4">下载源</span>
      {providers.length === 0 ? (
        <span className="text-cap text-ink-4">
          没有下载插件 —— 把 kind=provider 的插件丢进 plugins 目录
        </span>
      ) : (
        providers.map((p) => (
          <button
            key={p.file}
            type="button"
            role="switch"
            aria-checked={p.enabled}
            aria-label={(p.enabled ? '停用' : '启用') + '下载源 ' + p.file}
            disabled={busy === p.file}
            onClick={() => void toggle(p.file, !p.enabled)}
            title={p.file + ' · ' + (p.capabilities.join(' · ') || '未声明能力')}
            className={[
              'rounded-full border px-3 py-1 text-cap transition-colors disabled:opacity-40',
              p.enabled
                ? 'border-accent/40 bg-accent-soft text-accent'
                : 'border-line text-ink-4 hover:text-ink-2',
            ].join(' ')}
          >
            {p.name}
          </button>
        ))
      )}
      <span className="flex-1" />
      <button
        type="button"
        onClick={() => void reloadPlugins()}
        disabled={busy === '__reload__'}
        className="rounded-full px-2.5 py-1 text-cap text-ink-4 transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-40"
      >
        重新加载
      </button>
    </div>
  );
}

/** 状态徽标。四个状态四句话 —— 只用一个颜色点，用户看不出「已收到」还是「已拒绝」。 */
function StatusChip({ status }: { status: RequestStatus }) {
  // 与筛选标签同一套措辞（见上方 `FILTERS`）—— 同一状态在两处叫不同名字最容易被误解
  const [label, tone] = {
    pending: ['已收到', 'ok'],
    done: ['已添加', 'mute'],
    rejected: ['已拒绝', 'mute'],
  }[status] as [string, 'ok' | 'accent' | 'mute'];
  return <Tag tone={tone}>{label}</Tag>;
}

/**
 * 一条请求。结构与设置页的 `PanelRow` 同形（**左边文字块、右边控件**），
 * 只是左边多几行、右边是一组按钮。没直接用 `PanelRow`，是因为就地展开的操作区
 * （拒绝理由 / 选歌）要占满整行宽度。
 */
function RequestRow({
  req,
  isAdmin,
  busy,
  action,
  onAction,
  onCancel,
  onReject,
  onLink,
  onFetch,
  fetching,
  candidate,
  onApprove,
  onRejectCandidate,
  showStatus,
  progress,
  onSaveMeta,
}: {
  req: SongRequest;
  isAdmin: boolean;
  busy: boolean;
  action: 'reject' | 'link' | 'edit' | null;
  onAction: (kind: 'reject' | 'link' | 'edit') => void;
  onCancel: () => void;
  onReject: (reason: string) => void;
  onLink: (songId: number) => void;
  /** 触发自动获取（provider 下载 → 待确认） */
  onFetch: () => void;
  fetching: boolean;
  /** 这条请求最近一次「待确认」的候选（没有就不渲染） */
  candidate: FetchCandidate | null;
  onApprove: (candidateId: number) => void;
  onRejectCandidate: (candidateId: number) => void;
  /** 当前筛选是「全部 / 只看我的」时才显示状态徽标（按状态筛时是重复信息）。 */
  showStatus: boolean;
  /** 下载进度（没有就不渲染那一行）。 */
  progress: FetchProgress | null;
  /** 保存改后的信息（歌名/歌手/专辑/备注）。 */
  onSaveMeta: (meta: { title: string; artist: string; album: string; note: string }) => void;
}) {
  const [reason, setReason] = useState('');
  const settled = req.status === 'done' || req.status === 'rejected';

  return (
    <div className="group border-b border-line-weak px-3 py-3 last:border-b-0 hover:bg-surface-hover/40">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-lead text-ink">{req.title}</span>
            {showStatus && <StatusChip status={req.status} />}
            {req.vote_count > 1 && (
              <span className="shrink-0 text-cap text-ink-4">{req.vote_count} 人想要</span>
            )}
          </div>
          <div className="mt-0.5 truncate text-cap text-ink-4">
            {req.artist || '（没填歌手）'}
            {req.album ? ` · ${req.album}` : ''}
            {req.note ? ` · 备注：${req.note}` : ''}
            {req.status === 'rejected' && req.reject_reason
              ? ` · 拒绝理由：${req.reject_reason}`
              : ''}
            {req.status === 'done' && req.song_id != null ? ` · 已入库` : ''}
          </div>
          {progress && !progress.done && (
            <div className="mt-1 flex items-center gap-1.5 text-cap text-accent">
              {/* 一个很小的呼吸点：让人知道它真的在动，而不是卡死了 */}
              <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
              {progress.label}
              {progress.detail ? `（${progress.detail}）` : ''}
              <span className="text-ink-4">{Math.round(progress.elapsed_ms / 1000)}s</span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {req.status === 'done' && req.song_id != null && (
            <a
              href={'/songs/' + req.song_id + '/edit'}
              className="rounded-full px-3 py-1.5 text-cap text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
            >
              查看 #{req.song_id}
            </a>
          )}
          {isAdmin && !settled && action === null && (
            <>
              <Act onClick={onFetch} disabled={busy || fetching} primary>
                {fetching ? '搜索中…' : '搜索下载'}
              </Act>
              <Act onClick={() => onAction('edit')} disabled={busy}>
                编辑
              </Act>
              <Act onClick={() => onAction('link')} disabled={busy}>
                关联已有
              </Act>
              <Act onClick={() => onAction('reject')} disabled={busy}>
                拒绝
              </Act>
            </>
          )}
        </div>
      </div>

      {action === 'edit' && (
        <MetaEditor
          req={req}
          busy={busy}
          onSave={onSaveMeta}
          onCancel={onCancel}
        />
      )}

      {action === 'reject' && (
        <div className="flex flex-wrap items-center gap-2 pb-3">
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="拒绝理由（必填，提交人看得到）"
            className="h-8 min-w-[200px] flex-1 rounded-md border-0 bg-surface-hover px-3 text-note text-ink outline-0 placeholder:text-ink-4"
          />
          <Act onClick={() => onReject(reason.trim())} disabled={busy || !reason.trim()} danger>
            确认拒绝
          </Act>
          <Act onClick={onCancel}>取消</Act>
        </div>
      )}

      {candidate && (
        <div className="mt-3 rounded-lg border border-line-weak bg-black/30 p-3">
          <div className="flex items-start gap-3">
            <div className="h-14 w-14 shrink-0 overflow-hidden rounded-md bg-surface-hover">
              <img
                src={api.candidates.coverUrl(candidate.id)}
                alt=""
                className="h-full w-full object-cover"
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).style.visibility = 'hidden';
                }}
              />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-lead text-ink">
                  {candidate.title ?? req.title}
                </span>
                <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-cap text-accent">
                  待确认
                </span>
              </div>
              <div className="mt-0.5 truncate text-cap text-ink-4">
                {candidate.artist || '未知歌手'}
                {candidate.album ? ` · ${candidate.album}` : ''}
                {candidate.format ? ` · ${candidate.format}` : ''}
                {candidate.bitrate_bps ? ` · ${Math.round(candidate.bitrate_bps / 1000)} kbps` : ''}
                {candidate.duration_ms ? ` · ${mmss(candidate.duration_ms)}` : ''}
                {` · 匹配 ${Math.round(candidate.score * 100)}%`}
              </div>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-cap">
                <span className="shrink-0 text-ink-4">来自 {candidate.provider}</span>
                {candidate.source_url && (
                  <a
                    href={candidate.source_url}
                    target="_blank"
                    rel="noreferrer"
                    title={candidate.source_url}
                    className="min-w-0 truncate text-accent underline decoration-dotted underline-offset-2 hover:brightness-110"
                  >
                    原始链接
                  </a>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5 self-center">
              <Act onClick={() => onRejectCandidate(candidate.id)} disabled={busy}>
                不要这条
              </Act>
              <a
                href={'/candidates/' + candidate.id}
                className="rounded-full px-3.5 py-1.5 text-cap text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
              >
                详细确认
              </a>
              <Act onClick={() => onApprove(candidate.id)} disabled={busy} primary>
                接受并入库
              </Act>
            </div>
          </div>
          <div className="mt-3 flex items-center gap-3">
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <audio
              className="h-9 min-w-0 flex-1"
              controls
              preload="none"
              src={api.candidates.audioUrl(candidate.id)}
            />
          </div>
        </div>
      )}

      {action === 'link' && (
        <div className="mt-3 pb-1">
          <p className="mb-2 text-cap text-ink-3">
            搜一首已经在库里的歌 —— 关联后这条请求会直接标成「已添加」
          </p>
          <SongPicker busy={busy} onPick={onLink} onCancel={onCancel} />
        </div>
      )}
    </div>
  );
}

/**
 * 就地改请求的歌曲信息。
 *
 * 起因（实测）：提交时忘填歌手 → 下回来是别人唱的同名歌。这时候正确的动作是
 * 「补上歌手再重搜」，而不是删掉重提（那会丢掉票数）。保存后后端会把该请求下
 * 待确认的候选全部作废，所以下一步一定是重新搜索。
 */
function MetaEditor({
  req,
  busy,
  onSave,
  onCancel,
}: {
  req: SongRequest;
  busy: boolean;
  onSave: (meta: { title: string; artist: string; album: string; note: string }) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(req.title);
  const [artist, setArtist] = useState(req.artist ?? '');
  const [album, setAlbum] = useState(req.album ?? '');
  const [note, setNote] = useState(req.note ?? '');

  const dirty =
    title !== req.title ||
    artist !== (req.artist ?? '') ||
    album !== (req.album ?? '') ||
    note !== (req.note ?? '');

  return (
    <div className="mt-3 rounded-lg border border-line-weak bg-black/25 p-3">
      <p className="mb-2 text-cap text-ink-3">
        改完信息后，这条请求下待确认的候选会作废 —— 重新点「搜索下载」按新信息再搜一次
      </p>
      <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-x-2 gap-y-2">
        <span className="text-right text-cap text-ink-4">歌名</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
        <span className="text-right text-cap text-ink-4">歌手</span>
        <input
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
          placeholder="补上歌手，搜到的就不会是别人唱的了"
          className={FIELD}
        />
        <span className="text-right text-cap text-ink-4">专辑</span>
        <input value={album} onChange={(e) => setAlbum(e.target.value)} className={FIELD} />
        <span className="text-right text-cap text-ink-4">备注</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} className={FIELD} />
      </div>
      <div className="mt-3 flex gap-2">
        <Act
          onClick={() => onSave({ title, artist, album, note })}
          disabled={busy || !title.trim() || !dirty}
          primary
        >
          保存
        </Act>
        <Act onClick={onCancel}>取消</Act>
      </div>
    </div>
  );
}

/** 编辑器里的小输入框（和拒绝理由那条同款）。 */
const FIELD =
  'h-8 min-w-0 rounded-md border-0 bg-surface-hover px-3 text-note text-ink outline-0 placeholder:text-ink-4';

/** 小动作按钮。放在行右侧，必须轻 —— 胶囊 + 12px 字，别用实心大按钮抢视线。 */
function Act({
  children,
  onClick,
  disabled,
  danger,
  primary,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** 主操作（一行里只该有一颗）：实心橙。 */
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={[
        'shrink-0 rounded-full px-3.5 py-1.5 text-cap transition-colors disabled:opacity-40',
        primary
          ? 'bg-accent-soft font-medium text-accent hover:brightness-125'
          : danger
            ? 'text-accent hover:bg-accent-soft'
            : 'text-ink-3 hover:bg-surface-hover hover:text-ink',
      ].join(' ')}
    >
      {children}
    </button>
  );
}

/**
 * 关联歌曲用的即时搜索。
 *
 * 从**曲库**搜（`/api/search`），不是让管理员手输 song_id —— id 是内部编号，
 * 没有人记得住。250ms 防抖：不然打「七里香」会发三次请求。
 */
function SongPicker({
  busy,
  onPick,
  onCancel,
}: {
  busy: boolean;
  onPick: (songId: number) => void;
  onCancel: () => void;
}) {
  const [kw, setKw] = useState('');
  const [hits, setHits] = useState<Song[]>([]);
  const [searching, setSearching] = useState(false);

  const onKw = useCallback((v: string) => {
    setKw(v);
    const q = v.trim();
    if (!q) {
      setHits([]);
      return;
    }
    setSearching(true);
    // 防抖放在事件里而不是 useEffect：`useAsync` 是「deps 一变就重取」，
    // 没有等待窗口，不适合「打字触发」的场景。
    window.setTimeout(() => {
      api
        .search(q, { page_size: 6 })
        .then((r) => setHits(r.items))
        // 搜失败就当没结果 —— 这是辅助选择器，不值得为它弹错误条
        .catch(() => setHits([]))
        .finally(() => setSearching(false));
    }, 250);
  }, []);

  return (
    <>
      <input
        autoFocus
        value={kw}
        onChange={(e) => onKw(e.target.value)}
        placeholder="搜歌名 / 歌手 / 专辑"
        className="h-9 w-full max-w-[420px] rounded-lg border-0 bg-surface-hover px-3 text-note text-ink outline-0 placeholder:text-ink-4"
      />
      {kw.trim() && (
        <div className="mt-2 max-w-[420px] rounded-lg bg-black/25 p-1">
          {hits.length === 0 ? (
            <p className="px-3 py-2 text-cap text-ink-4">
              {searching ? '搜索中…' : '没有匹配的歌曲'}
            </p>
          ) : (
            hits.map((s) => (
              <button
                key={s.id}
                type="button"
                disabled={busy}
                onClick={() => onPick(s.id)}
                className="flex w-full items-baseline gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-surface-hover disabled:opacity-40"
              >
                <span className="min-w-0 flex-1 truncate text-note text-ink-2">
                  {s.title ?? '（无标题）'}
                </span>
                <span className="min-w-0 shrink-0 truncate text-cap text-ink-4">
                  {s.artists ?? ''}
                </span>
              </button>
            ))
          )}
        </div>
      )}
      <button
        type="button"
        onClick={onCancel}
        className="mt-2 text-cap text-ink-4 transition-colors hover:text-ink-2"
      >
        取消
      </button>
    </>
  );
}

/** 毫秒 → 4:59（候选试听面板用）。 */
function mmss(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}