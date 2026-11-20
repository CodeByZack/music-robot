import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FetchCandidate,
  FetchProgress,
  RequestStatus,
  Song,
  SongRequest,
} from '@music-robot/core';
import { Panel, PanelButton, PanelRow as Row, PanelState, Tag } from '@/components/panel.tsx';
import { Toggle } from '@/components/toggle.tsx';
import { Act } from '@/components/act.tsx';
import { CandidateCard } from './requests/candidate-card.tsx';
import { MetaEditor } from './requests/meta-editor.tsx';
import { ProviderPlugins } from './requests/provider-plugins.tsx';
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
      // **一条请求**拿全部：以前是「每条待处理 × 2 个请求」，20 条就每秒 26 个请求
      const res = await api.requests.progressBatch(ids).catch(() => null);
      if (!alive || !res) return;

      setProgress((prev) => {
        const next = { ...prev };
        for (const it of res.items) {
          // 失败也要**留在状态里**：它是最需要被看到的一条。
          if (it.progress && (it.progress.stage === 'failed' || !it.progress.done)) {
            next[it.request_id] = it.progress;
          } else {
            delete next[it.request_id];
          }
        }
        return next;
      });

      setCandidates((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const it of res.items) {
          if (it.review && prev[it.request_id]?.id !== it.review.id) {
            next[it.request_id] = it.review;
            changed = true;
          }
          if (it.review && watchRef.current.delete(it.request_id)) toast('下载完成，等你确认');
          if (!it.review && it.progress?.stage === 'failed' && watchRef.current.delete(it.request_id)) {
            toast(
              it.progress.detail
                ? '获取失败：' + it.progress.detail
                : '获取失败，细节见卡片里的原因',
            );
          }
        }
        return changed ? next : prev;
      });
    }

    void tick();
    const timer = window.setInterval(() => void tick(), 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [pendingIds, isAdmin]);

  /** 自动获取开关：后端持久化；失败回滚视觉状态（不然开关和实际行为会脱节）。 */
  async function toggleAutoFetch() {
    if (autoFetch === null) return;
    const next = !autoFetch;
    setAutoFetch(next);
    try {
      await api.requests.setAutoFetch(next);
      toast(next ? '新请求会自动搜索下载' : '已关闭自动获取');
    } catch (e) {
      setAutoFetch(!next);
      toast(messageOf(e));
    }
  }

  return (
    <>
      {/* 下载源（provider）单独一张 Panel，结构对齐「刮削管理 → 插件」那块；
          以前它是请求卡片里的一条分隔行，看着像筛选条的附庸。 */}
      {isAdmin && <ProviderPlugins />}

      {/* 版式对齐「刮削管理」：标题 + 说明 + 右上主操作，下面先是开关行、再是列表 */}
      <Panel
        title="请求"
        hint="点歌收件箱 —— 处理完的留在「已添加 / 已拒绝」里，不会消失。"
        actions={
          <PanelButton onClick={() => setComposing(true)} title="点一首">
            <svg
              className="ico-sm"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
            >
              <path d="M8 3v10M3 8h10" />
            </svg>
            点一首
          </PanelButton>
        }
      >
        {isAdmin && (
          <Row
            label="新请求自动搜索下载"
            hint="新请求一到就自动找音源；下完停在「待确认」等你点头。"
            onClick={() => void toggleAutoFetch()}
          >
            <Toggle
              checked={autoFetch === true}
              disabled={autoFetch === null}
              onChange={() => void toggleAutoFetch()}
              label="新请求自动搜索下载"
            />
          </Row>
        )}

        {/* 状态筛选条：左筛选、右范围 */}
        {isAdmin && (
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
                    'rounded-md px-3 py-1.5 text-cap transition-colors',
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
          {/* 「只看我的」是**范围**不是状态，所以单独一颗、靠右放 —— 以前它占一整行。
              自动获取已经挪到上面的开关行（和「刮削」那节的两个开关同一套写法）。 */}
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => setMineOnly((v) => !v)}
            aria-pressed={mineOnly}
            title={mineOnly ? '只显示你自己提交的请求' : '显示所有人提交的请求，按想要的人数排序'}
            className={[
              'rounded-md border px-3 py-1.5 text-cap transition-colors',
              mineOnly
                ? 'border-line bg-surface text-ink'
                : 'border-transparent text-ink-3 hover:bg-surface-hover hover:text-ink',
            ].join(' ')}
          >
            只看我的
          </button>
        </div>
        )}

        {err && <p className="py-3 text-note text-accent">{err}</p>}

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
                className="rounded-md px-3 py-1.5 text-cap text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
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
          {progress && (progress.stage === 'failed' || !progress.done) && (
            progress.stage === 'failed' ? (
              <div className="mt-1 text-cap leading-5 text-danger-ink">
                获取失败：{progress.detail ?? '没有更多信息'}
                {progress.elapsed_ms > 0
                  ? `（${Math.round(progress.elapsed_ms / 1000)}s）`
                  : ''}
              </div>
            ) : (
              <div className="mt-1 flex items-center gap-1.5 text-cap text-accent">
                {/* 一个很小的呼吸点：让人知道它真的在动，而不是卡死了 */}
                <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
                {progress.label}
                {progress.detail ? `（${progress.detail}）` : ''}
                <span className="text-ink-4">{Math.round(progress.elapsed_ms / 1000)}s</span>
              </div>
            )
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {req.status === 'done' && req.song_id != null && (
            <a
              href={'/songs/' + req.song_id + '/edit'}
              className="rounded-md px-3 py-1.5 text-cap text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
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
        <CandidateCard
          candidate={candidate}
          req={req}
          busy={busy}
          onApprove={onApprove}
          onReject={onRejectCandidate}
        />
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