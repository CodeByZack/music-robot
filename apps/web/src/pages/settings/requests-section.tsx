import { useCallback, useEffect, useState } from 'react';
import type { FetchCandidate, RequestStatus, Song, SongRequest } from '@music-robot/core';
import { Panel, PanelState, TableHead, TableRow, Tag } from '@/components/panel.tsx';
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
  { id: 'all', label: '全部' },
  // ⚠️ `pending` 是后端四个状态之一（新请求的初始值，`pending → processing` 是状态机的
  // 起点），**不是**可以省掉的一档。标签写「已收到」而不是后端注释里的「待处理」：
  // 「待处理」读起来像积压的任务，它的实际语义是「收到了、还没开始」——
  // 用户 2026-10-02 就是被这个词绊住的（以为没有这个状态）。
  { id: 'pending', label: '已收到' },
  { id: 'processing', label: '处理中' },
  { id: 'done', label: '已添加' },
  { id: 'rejected', label: '已拒绝' },
];

export function RequestsSection() {
  const { user } = useSession();
  const isAdmin = user?.role === 'admin';
  const [filter, setFilter] = useState<'all' | RequestStatus>('all');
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
  const [action, setAction] = useState<{ id: number; kind: 'reject' | 'link' } | null>(null);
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
  // 自动模式（默认关）：新请求一到就后台搜/下，人只在最后确认。
  const [autoFetch, setAutoFetch] = useState<boolean | null>(null);
  const [candidates, setCandidates] = useState<Record<number, FetchCandidate>>({});

  async function startFetch(requestId: number) {
    setFetching(requestId);
    try {
      await api.requests.fetch(requestId);
      toast('已开始搜索下载，完成后会出现在这里');
      for (let i = 0; i < 45; i += 1) {
        await new Promise((r) => setTimeout(r, 2000));
        const res = await api.requests.candidates(requestId);
        const review = res.items.find((c) => c.status === 'review');
        if (review) {
          setCandidates((prev) => ({ ...prev, [requestId]: review }));
          toast('下载完成，等你确认');
          return;
        }
        const failed = res.items.find((c) => c.status === 'failed');
        if (failed) {
          toast(failed.error ? `获取失败：${failed.error}` : '获取失败');
          return;
        }
      }
      toast('还没下完，稍后刷新看看');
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
    .filter((r) => r.status === 'pending' || r.status === 'processing')
    .map((r) => r.id)
    .join(',');
  useEffect(() => {
    if (!isAdmin) return;
    void api.requests
      .autoFetch()
      .then((r) => setAutoFetch(r.enabled))
      .catch(() => setAutoFetch(false));
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin || pendingIds === '') return;
    let alive = true;
    void (async () => {
      for (const id of pendingIds.split(',').map(Number)) {
        try {
          const res = await api.requests.candidates(id);
          const review = res.items.find((c) => c.status === 'review');
          if (alive && review) setCandidates((prev) => ({ ...prev, [id]: review }));
        } catch {
          /* 读不到候选不影响列表 */
        }
      }
    })();
    return () => {
      alive = false;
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

        {error ? (
          <PanelState tone="bad">{error}</PanelState>
        ) : loading ? (
          <PanelState>读取中…</PanelState>
        ) : items.length === 0 ? (
          /* 空状态写得具体点：区分「这一档是空的」与「压根没人点过」，
             否则用户会以为筛选坏了。 */
          <PanelState>
            {filter === 'all' && !mineOnly
              ? isAdmin
                ? '还没有人点歌。'
                : '你还没有提交过点歌请求。'
              : mineOnly
                ? '你没有符合这一档的请求。'
                : '这一档里没有请求。'}
          </PanelState>
        ) : (
          <>
            <TableHead>
              <span className="min-w-0 flex-1">歌曲</span>
              <span className="w-[76px] shrink-0">状态</span>
              <span className="w-[64px] shrink-0 text-right">想要</span>
              <span className="w-[240px] shrink-0 text-right">操作</span>
            </TableHead>
            {items.map((r) => (
            <RequestRow
              key={r.id}
              req={r}
              isAdmin={isAdmin}
              busy={busy}
              action={action?.id === r.id ? action.kind : null}
              onAction={(kind) => setAction({ id: r.id, kind })}
              onCancel={() => setAction(null)}
              onProcess={() =>
                run(() => api.requests.update(r.id, { status: 'processing' }), '已标为处理中')
              }
              onReject={(reason) =>
                run(
                  () => api.requests.update(r.id, { status: 'rejected', reject_reason: reason }),
                  '已拒绝这条请求',
                )
              }
              onLink={(songId) => run(() => api.requests.link(r.id, songId), '已关联到曲库里的歌')}
              onFetch={() => void startFetch(r.id)}
              fetching={fetching === r.id}
              candidate={candidates[r.id] ?? null}
              onApprove={(candidateId) => void approve(candidateId)}
              onRejectCandidate={(candidateId) => void rejectCandidate(candidateId)}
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
    processing: ['处理中', 'accent'],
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
  onProcess,
  onReject,
  onLink,
  onFetch,
  fetching,
  candidate,
  onApprove,
  onRejectCandidate,
}: {
  req: SongRequest;
  isAdmin: boolean;
  busy: boolean;
  action: 'reject' | 'link' | null;
  onAction: (kind: 'reject' | 'link') => void;
  onCancel: () => void;
  onProcess: () => void;
  onReject: (reason: string) => void;
  onLink: (songId: number) => void;
  /** 触发自动获取（provider 下载 → 待确认） */
  onFetch: () => void;
  fetching: boolean;
  /** 这条请求最近一次「待确认」的候选（没有就不渲染） */
  candidate: FetchCandidate | null;
  onApprove: (candidateId: number) => void;
  onRejectCandidate: (candidateId: number) => void;
}) {
  const [reason, setReason] = useState('');
  const settled = req.status === 'done' || req.status === 'rejected';

  return (
    <div className="border-b border-line-weak last:border-b-0">
      <TableRow className="border-b-0">
        <div className="min-w-0 flex-1">
          <span className="block truncate text-lead text-ink">{req.title}</span>
          <span className="block truncate text-cap text-ink-4">
            {req.artist || '（没填歌手）'}
            {req.album ? ` · ${req.album}` : ''}
            {req.note ? ` · 备注：${req.note}` : ''}
            {req.status === 'rejected' && req.reject_reason
              ? ` · 拒绝理由：${req.reject_reason}`
              : ''}
            {req.song_id != null && req.status === 'done' ? ` · 已关联 #${req.song_id}` : ''}
          </span>
        </div>

        <span className="w-[76px] shrink-0">
          <StatusChip status={req.status} />
        </span>

        {/* 票数 = 有多少人想要。新建时就是 1，所以「1 人」是正常状态，不是异常。 */}
        <span className="w-[64px] shrink-0 text-right text-cap text-ink-4 tabular-nums">
          {req.vote_count} 人
        </span>

        <span className="flex w-[240px] shrink-0 justify-end gap-1.5">
          {isAdmin && !settled && action === null && (
            <>
              <Act onClick={onFetch} disabled={busy || fetching}>
                {fetching ? '搜索中…' : '搜索下载'}
              </Act>
              {req.status === 'pending' && (
                <Act onClick={onProcess} disabled={busy}>
                  开始处理
                </Act>
              )}
              <Act onClick={() => onAction('link')} disabled={busy}>
                已有，关联
              </Act>
              <Act onClick={() => onAction('reject')} disabled={busy}>
                拒绝
              </Act>
            </>
          )}
        </span>
      </TableRow>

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
        <div className="mb-3 rounded-lg border border-line-weak bg-black/25 p-3">
          <div className="flex flex-wrap items-center gap-2 text-cap text-ink-4">
            <span className="text-ink-2">已下载，等你确认</span>
            <span>· {candidate.provider}</span>
            {candidate.format && <span>· {candidate.format}</span>}
            {candidate.bitrate_bps ? (
              <span>· {Math.round(candidate.bitrate_bps / 1000)} kbps</span>
            ) : null}
            {candidate.duration_ms ? (
              <span>· {mmss(candidate.duration_ms)}</span>
            ) : null}
            <span>· 匹配 {Math.round(candidate.score * 100)}%</span>
          </div>
          <div className="mt-1 text-cap text-ink-3">
            {candidate.title ?? req.title}
            {candidate.artist ? ` — ${candidate.artist}` : ''}
            {candidate.album ? ` · ${candidate.album}` : ''}
          </div>
          {candidate.error && (
            <div className="mt-1 text-cap text-accent">{candidate.error}</div>
          )}
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <audio
            className="mt-2 w-full"
            controls
            preload="none"
            src={api.candidates.audioUrl(candidate.id)}
          />
          <div className="mt-2 flex gap-2">
            <Act onClick={() => onApprove(candidate.id)} disabled={busy} danger={false}>
              接受并入库
            </Act>
            <Act onClick={() => onRejectCandidate(candidate.id)} disabled={busy}>
              不要这条
            </Act>
          </div>
        </div>
      )}

      {action === 'link' && (
        <div className="pb-3">
          <p className="mb-2 text-cap text-ink-3">
            搜一首已经在库里的歌 —— 关联后这条请求会直接标成「已添加」
          </p>
          <SongPicker busy={busy} onPick={onLink} onCancel={onCancel} />
        </div>
      )}
    </div>
  );
}

/** 小动作按钮。放在行右侧，必须轻 —— 胶囊 + 12px 字，别用实心大按钮抢视线。 */
function Act({
  children,
  onClick,
  disabled,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={[
        'shrink-0 rounded-full px-3 py-1.5 text-cap transition-colors disabled:opacity-40',
        danger
          ? 'bg-accent-soft text-accent hover:brightness-125'
          : 'bg-surface-hover text-ink-2 hover:brightness-125',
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
