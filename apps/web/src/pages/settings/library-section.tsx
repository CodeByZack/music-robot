import { useCallback, useState } from 'react';
import type { Job, LibraryRoot, LibraryStats } from '@music-robot/core';
import { Progress, useJobPoll } from '@/components/job-progress.tsx';
import { Panel, PanelAlert, PanelButton, PanelState, Tag } from '@/components/panel.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync, type AsyncState } from '@/lib/use-async.tsx';

/**
 * 设置 → 音乐库（**仅 admin 可见**）。
 *
 * 三张卡，照用户 2026-11-06 给的参考图排：
 *   1. **曲库路径** —— 一条根一个「路径框 + 移除」，最后一个输入框加新的；
 *   2. **扫描** —— 主按钮（开始扫描）在卡片标题右边，下面一行「上次扫描」状态；
 *   3. **定时扫描** —— 间隔分段控件 + 一行「下次扫描」。
 *
 * 参考图的按钮是**描边款**（浏览 / 开始扫描），不是实心胶囊，这里跟着改：卡片里
 * 的按钮一律描边，实心橙色只留给「这一步真的要按下去」的主操作。
 *
 * 「刮削」（写不写文件、什么时候刮）2026-10-16 搬去了它自己的分节 —— 它和「插件」
 * 是同一件事的两半（插件决定抓什么、这个开关决定结果落哪），放在这里只会让人来回跳。
 */

function FolderIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M2 4.6c0-.6.5-1.1 1.1-1.1h3l1.4 1.6h5.4c.6 0 1.1.5 1.1 1.1v5.2c0 .6-.5 1.1-1.1 1.1H3.1c-.6 0-1.1-.5-1.1-1.1z" />
    </svg>
  );
}

/** 一个库根：一个路径框 + 一颗「移除」。路径框做成输入框的样子，是参考图的手势。 */
function RootRow({
  root,
  busy,
  onRemove,
}: {
  root: LibraryRoot;
  busy: boolean;
  onRemove: () => void;
}) {
  // resolved 与 path 相同时不重复显示（配置里本来就写的绝对路径）
  const showResolved = root.resolved !== null && root.resolved !== root.path;
  const damaged = !root.readable || root.nested_in !== null;
  return (
    <div className="border-b border-line-weak py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md bg-black/25 px-3 py-2">
          <FolderIcon className="ico-sm shrink-0 text-ink-4" />
          <code className="min-w-0 flex-1 truncate font-mono text-note text-ink" title={root.path}>
            {root.path}
          </code>
          {/* 正常的一根不挂徽标（「可读」是常态，不是信息）；只有出问题才在路径后面点一下。 */}
          {!root.readable && <Tag tone="accent">读不到</Tag>}
          {root.nested_in && <Tag tone="accent">嵌套</Tag>}
        </div>
        <PanelButton onClick={onRemove} disabled={busy}>
          移除
        </PanelButton>
      </div>
      {/* 只有出问题时才有第二行 —— 正常的一根就是一行，列表才读得快。 */}
      {damaged && (
        <div className="mt-1.5 space-y-1 text-cap leading-5 text-ink-4">
          {root.nested_in && (
            <div className="text-accent">
              嵌在 <code className="font-mono">{root.nested_in}</code> 里，同一批文件会被扫两遍 ——
              建议只留外层。
            </div>
          )}
          {!root.readable && (
            <div className="text-accent">
              服务端看不到这个目录（外接盘没挂上 / 路径拼错 / 权限不够），扫描时整根跳过。
            </div>
          )}
          {showResolved && (
            <div>
              实际指向 <code className="font-mono text-ink-3">{root.resolved}</code>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 「曲库路径」卡 —— **可增删，改完立即生效**（2026-10-16 起）。
 *
 * 语义由后端 `server::library_roots` 定：**数据库是权威**，env / config.json 只在数据库
 * 还没有那一行时作「首次种子」。所以这里保存 = 校验 + 落库 + 换掉内存里的那份，**不用重启**。
 *
 * 界面必须把「现在是哪一态」说清楚（`roots_source`）：说不清就会出现反向的旧陷阱 ——
 * 用户改了 `.env`、重启、什么都没变，还不知道为什么。
 */
function RootsPanel({ stats, onChanged }: { stats: LibraryStats; onChanged: () => void }) {
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const paths = stats.roots.map((r) => r.path);

  /** 一次改动 = 发**全量**列表（后端就是这么定的：增量要处理「删的是哪一条」的歧义）。 */
  async function save(next: string[]) {
    setBusy(true);
    setErr(null);
    try {
      await api.library.setRoots(next);
      setExtra('');
      toast('曲库路径已更新');
      onChanged();
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    // 2026-11-06：卡片下面那两句说明（「新增或移除立即生效…还要再跑一次扫描」
    // 和「库根由数据库管理 —— 环境变量与 config.json 不再生效」）用户说多余，删了。
    <Panel title="曲库路径">
      {stats.roots.length === 0 ? (
        <PanelState>还没有配置库根。</PanelState>
      ) : (
        stats.roots.map((root) => (
          <RootRow
            key={root.path}
            root={root}
            busy={busy}
            onRemove={() => save(paths.filter((p) => p !== root.path))}
          />
        ))
      )}

      {err && <PanelAlert>{err}</PanelAlert>}

      <div className="flex flex-wrap items-center gap-2 pt-3">
        <input
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
          placeholder="/Volumes/外接盘/Music"
          spellCheck={false}
          disabled={busy}
          className="h-9 min-w-[220px] flex-1 rounded-md bg-black/30 px-3 font-mono text-note text-ink outline-none placeholder:text-ink-4 focus:ring-1 focus:ring-accent"
        />
        <PanelButton
          onClick={() => save([...paths, extra.trim()])}
          disabled={busy || extra.trim() === ''}
        >
          添加
        </PanelButton>
      </div>
    </Panel>
  );
}

export function LibrarySection() {
  const stats = useAsync(useCallback(() => api.library.stats(), []));
  const [scanJob, setScanJob] = useJobPoll();
  // 自动扫描的状态**只取一次**，给「扫描」和「定时扫描」两张卡共用（两处都要显示它）
  const auto = useAsync(useCallback(() => api.jobs.autoScan(), []));
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();

  /** 手动扫一次。 */
  async function startScan() {
    setErr(null);
    try {
      const acc = await api.jobs.startScan();
      const job: Job = {
        batch_id: acc.batch_id,
        kind: acc.kind,
        status: 'running',
        started_at: Date.now(),
        finished_at: null,
        total: 0,
        done: 0,
        failed: 0,
        skipped: 0,
        message: null,
      };
      // 立刻拉一次拿到总数，进度条才有分母
      const first = await api.jobs.scan(acc.batch_id);
      setScanJob({ ...job, ...first });
      toast('已开始扫描');
    } catch (e) {
      setErr(messageOf(e));
    }
  }

  const running = scanJob?.status === 'running';
  const last = auto.data;

  return (
    <>
      {err && <PanelAlert>{err}</PanelAlert>}

      {stats.error ? (
        <Panel title="曲库路径">
          <PanelState tone="bad">{stats.error}</PanelState>
        </Panel>
      ) : stats.loading || !stats.data ? (
        <Panel title="曲库路径">
          <PanelState>读取中…</PanelState>
        </Panel>
      ) : (
        <RootsPanel stats={stats.data} onChanged={stats.reload} />
      )}

      <Panel
        title="扫描"
        hint="只读文件，不改内容；新进来的歌一律先算「待刮削」。"
        actions={
          <PanelButton onClick={startScan} disabled={running}>
            <svg className="ico-sm" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
              <path d="M5 3.5v9L13 8z" />
            </svg>
            {running ? '扫描中…' : '开始扫描'}
          </PanelButton>
        }
      >
        {/* 参考图里这一行是「绿勾 + 上次扫描：…」。系统里没有「成功色」这个令牌
            （彩色只留给强调色），所以勾用 ink-3，失败时才转成强调色。 */}
        <div className="flex flex-wrap items-center gap-2 py-3 text-note">
          <svg className="ico-sm shrink-0 text-ink-3" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M3 8.4 6.2 11.6 13 4.8" />
          </svg>
          {last?.last_finished_at != null ? (
            <>
              <span className={last.last_ok ? 'text-ink-2' : 'text-accent'}>
                上次扫描 {fmtTime(last.last_finished_at)} · {last.last_ok ? '成功' : '失败'}
              </span>
              {last.last_message && (
                <span
                  className="min-w-0 flex-1 truncate text-cap text-ink-4"
                  title={last.last_message}
                >
                  {last.last_message}
                </span>
              )}
            </>
          ) : (
            <span className="text-ink-4">还没扫过</span>
          )}
        </div>
        {scanJob && <Progress job={scanJob} />}
      </Panel>

      <AutoScanPanel auto={auto} />
    </>
  );
}

/**
 * 「定时扫描」卡 —— 只回答三个问题：现在开没开、下一次什么时候。
 *
 * 定时扫描**没有 batch_id 可轮询**（它按时钟自己开始），真正的进度在上一张卡里。
 * 间隔存在后端 `server_settings` 表里（**不写配置文件** —— 配置优先级是
 * CLI > 环境变量 > config.json，界面代写文件会出现「看着成功了、重启没变化」），
 * 所以关掉浏览器、重启服务都照旧生效。
 */
function AutoScanPanel({ auto }: { auto: AsyncState<Awaited<ReturnType<typeof api.jobs.autoScan>>> }) {
  const { data, error, loading, reload } = auto;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();

  async function setMinutes(minutes: number) {
    setBusy(true);
    setErr(null);
    try {
      await api.jobs.setAutoScan(minutes);
      toast(minutes > 0 ? `定时扫描已设为每 ${minutes} 分钟` : '定时扫描已关闭');
      reload();
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <Panel title="定时扫描">
        <PanelState tone="bad">{error}</PanelState>
      </Panel>
    );
  }
  if (loading || !data) {
    return (
      <Panel title="定时扫描">
        <PanelState>读取中…</PanelState>
      </Panel>
    );
  }

  const on = data.interval_minutes > 0;
  const presets: Array<{ label: string; minutes: number }> = [
    { label: '关闭', minutes: 0 },
    { label: '15 分钟', minutes: 15 },
    { label: '1 小时', minutes: 60 },
    { label: '6 小时', minutes: 360 },
    { label: '24 小时', minutes: 1440 },
  ];

  return (
    <Panel title="定时扫描" hint="到点扫一遍磁盘现状；已有扫描在跑时，这一拍跳过。">
      <div className="flex flex-wrap items-center gap-2 py-3">
        <div className="flex shrink-0 items-center gap-0.5 rounded-md bg-surface p-0.5">
          {presets.map((preset) => {
            const active = data.interval_minutes === preset.minutes;
            return (
              <button
                key={preset.minutes}
                type="button"
                onClick={() => setMinutes(preset.minutes)}
                disabled={busy || active}
                className={[
                  'h-8 rounded-sm px-3 text-note transition-colors disabled:cursor-default',
                  active ? 'bg-accent-strong font-medium text-canvas' : 'text-ink-3 hover:text-ink',
                ].join(' ')}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {err && <p className="pb-2 text-note text-accent">{err}</p>}

      <div className="flex flex-wrap items-center gap-2 border-t border-line-weak py-3 text-note text-ink-3">
        <svg className="ico-sm shrink-0 text-ink-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="8" cy="8" r="5.6" />
          <path d="M8 5v3.2l2 1.2" />
        </svg>
        {on ? (
          <span>
            下次扫描{' '}
            <span className="text-ink-2">
              {data.next_run_at !== null ? fmtTime(data.next_run_at) : '—'}
            </span>
            <span className="text-ink-4"> · 每 {data.interval_minutes} 分钟</span>
          </span>
        ) : (
          <span className="text-ink-4">已关闭 —— 只在手动点「开始扫描」时扫。</span>
        )}
      </div>
    </Panel>
  );
}

/** Unix 毫秒 → 本地时间（`HH:MM` 或 `MM-DD HH:MM`，跨天时带日期）。 */
function fmtTime(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === now.toDateString()) return hm;
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm}`;
}
