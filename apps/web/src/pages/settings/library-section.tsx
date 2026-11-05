import { useCallback, useState } from 'react';
import type { Job, LibraryRoot, LibraryStats } from '@music-robot/core';
import { Progress, useJobPoll } from '@/components/job-progress.tsx';
import { Panel, PanelRow as Row } from '@/components/panel.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 设置 → 音乐库（**仅 admin 可见**）。
 *
 * 这一节只剩两件事：
 *   1. **文件在哪** —— 库根路径，可增删、改完立即生效；
 *   2. 怎么把新文件**扫进来** —— 手动扫一次 + 定时自动扫（同一个面板的两档）。
 *
 * 「刮削」（写不写文件、什么时候刮）2026-10-16 搬去了它自己的分节 —— 它和「插件」
 * 是同一件事的两半（插件决定抓什么、这个开关决定结果落哪），放在这里只会让人来回跳。
 */



/** 小圆角标签。`tone` 决定配色，只用来表达「好 / 有问题 / 中性」。 */
function Chip({ tone, children }: { tone: 'ok' | 'bad' | 'mute'; children: React.ReactNode }) {
  const cls =
    tone === 'ok'
      ? 'bg-white/8 text-ink-2'
      : tone === 'bad'
        ? 'bg-accent-soft text-accent'
        : 'bg-white/6 text-ink-3';
  return <span className={`shrink-0 rounded-full px-2 py-[3px] text-xs ${cls}`}>{children}</span>;
}

/**
 * 一个库根的展示 + 移除。
 *
 * 三件事必须一眼可见，因为它们各自对应一类「库是空的但不知道为什么」：
 *   * 路径**是不是存在**（`readable`）—— 外接盘没挂上时就是这个样子；
 *   * 解析到**哪个绝对路径**（`resolved`）—— 配置里写的可能是 `./fixtures` 这种
 *     相对路径，不显示解析结果的话没人知道它到底指哪；
 *   * 有没有**嵌在别的根里** —— 嵌套会让同一批文件被扫两遍。
 */
function RootRow({
  root,
  index,
  busy,
  onRemove,
}: {
  root: LibraryRoot;
  index: number;
  busy: boolean;
  onRemove: () => void;
}) {
  // resolved 与 path 相同时不重复显示（配置里本来就写的绝对路径）
  const showResolved = root.resolved !== null && root.resolved !== root.path;
  return (
    <div className="border-b border-line-weak py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-micro tracking-[.18em] text-ink-4 uppercase">根 {index + 1}</span>
        <code className="min-w-0 flex-1 truncate font-mono text-xs text-ink" title={root.path}>
          {root.path}
        </code>
        {root.readable ? <Chip tone="ok">可读</Chip> : <Chip tone="bad">读不到</Chip>}
        {root.nested_in && <Chip tone="bad">嵌在别的根里</Chip>}
        <button
          type="button"
          onClick={onRemove}
          disabled={busy}
          className="h-[28px] shrink-0 rounded-full bg-surface px-3 text-note text-ink-2 transition-colors hover:bg-surface-hover disabled:opacity-40"
        >
          移除
        </button>
      </div>
      {(showResolved || root.nested_in || !root.readable) && (
        <div className="mt-1.5 space-y-1 pl-[52px] text-xs text-ink-3">
          {showResolved && (
            <div>
              实际指向 <code className="font-mono text-ink-2">{root.resolved}</code>
            </div>
          )}
          {root.nested_in && (
            <div className="text-accent">
              它在 <code className="font-mono">{root.nested_in}</code> 里面 —— 同一个根嵌套另一个根，
              会让同一批文件被扫两遍。建议只留外层那个。
            </div>
          )}
          {!root.readable && (
            <div className="text-accent">
              服务端看不到这个目录：外接盘没挂上、路径拼错、或者进程权限不够。
              扫描时这一根会<b>整根跳过</b>（不会启动失败），所以库看起来永远是空的。
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 「曲库路径」面板 —— **可增删，改完立即生效**（2026-10-16 起）。
 *
 * 语义由后端 `server::library_roots` 定：**数据库是权威**，env / config.json 只在数据库
 * 还没有那一行时作"首次种子"。所以这里保存 = 校验 + 落库 + 换掉内存里的那份，**不用重启**。
 *
 * 界面必须把"现在是哪一态"说清楚（`roots_source`）：说不清就会出现反向的旧陷阱 ——
 * 用户改了 `.env`、重启、什么都没变，还不知道为什么。
 */
function RootsPanel({ stats, onChanged }: { stats: LibraryStats; onChanged: () => void }) {
  const [extra, setExtra] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fromDb = stats.roots_source === 'database';
  const paths = stats.roots.map((r) => r.path);

  /** 一次改动 = 发**全量**列表（后端就是这么定的：增量要处理"删的是哪一条"的歧义）。 */
  async function save(next: string[]) {
    setBusy(true);
    setErr(null);
    try {
      await api.library.setRoots(next);
      setExtra('');
      onChanged();
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="曲库路径"
      actions={<span className="text-xs text-ink-4">共 {stats.roots.length} 个根</span>}
    >
      {stats.roots.length === 0 ? (
        <p className="py-6 text-center text-nav text-ink-4">没有配置任何库根。</p>
      ) : (
        stats.roots.map((root, i) => (
          <RootRow
            key={root.path}
            root={root}
            index={i}
            busy={busy}
            onRemove={() => save(paths.filter((p) => p !== root.path))}
          />
        ))
      )}

      {err && <p className="mt-3 rounded-md bg-accent-soft px-4 py-3 text-note text-accent">{err}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <input
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
          placeholder="/Volumes/外接盘/Music"
          spellCheck={false}
          disabled={busy}
          className="h-[34px] min-w-[220px] flex-1 rounded-md bg-black/30 px-3 font-mono text-xs text-ink outline-none placeholder:text-ink-4 focus:ring-1 focus:ring-accent"
        />
        <button
          type="button"
          onClick={() => save([...paths, extra.trim()])}
          disabled={busy || extra.trim() === ''}
          className="h-[34px] shrink-0 rounded-full bg-accent px-4 text-nav font-medium text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
        >
          添加
        </button>
      </div>

      <div className="mt-3 text-xs text-ink-3">
        {fromDb ? (
          <>
            库根存在<b>数据库</b>里（在界面上改过）—— 环境变量与 config.json 已不再生效。
          </>
        ) : (
          <>
            库根目前来自<b>配置文件 / 环境变量</b>（
            <code className="font-mono">MR_LIBRARY_ROOTS</code>）。在这里改动之后，库根就由
            <b>数据库接管</b>，那两个地方不再生效。
          </>
        )}
      </div>

      <div className="mt-2 text-xs text-accent">
        改动<b>立即生效</b>；但<b>文件不会自己进来</b> —— 还要再手动跑一次「扫描」。
      </div>
    </Panel>
  );
}

export function LibrarySection() {
  const stats = useAsync(useCallback(() => api.library.stats(), []));
  const [scanJob, setScanJob] = useJobPoll();
  const [err, setErr] = useState<string | null>(null);

  /** 手动扫一次。定时那半在下面的 [AutoScanPanel]（同一块面板的第二档）。 */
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
    } catch (e) {
      setErr(messageOf(e));
    }
  }

  return (
    <>
      {err && (
        <p className="mb-4 rounded-md bg-accent-soft px-4 py-3 text-note text-accent">{err}</p>
      )}

      {stats.error ? (
        <Panel title="曲库路径">
          <p className="py-8 text-center text-nav text-ink-3">{stats.error}</p>
        </Panel>
      ) : stats.loading || !stats.data ? (
        <Panel title="曲库路径">
          <p className="py-8 text-center text-nav text-ink-4">读取中…</p>
        </Panel>
      ) : (
        <>
          <RootsPanel stats={stats.data} onChanged={stats.reload} />
        </>
      )}

      <Panel title="扫描">
        <Row
          label="立即扫描一次"
          hint="只读文件、不改内容；新歌一律进「待刮削」。并发触发会被 409 拒绝。"
        >
          <button
            onClick={startScan}
            disabled={scanJob?.status === 'running'}
            className="h-[34px] rounded-full bg-surface px-3.5 text-nav transition-colors hover:bg-surface-hover disabled:opacity-40"
          >
            {scanJob?.status === 'running' ? '扫描中…' : '开始扫描'}
          </button>
        </Row>
        {scanJob && <Progress job={scanJob} />}

        <AutoScanPanel />
      </Panel>

    </>
  );
}

/**
 * 「定时刷新」那一档 —— 与上面「现在立刻扫一次」是**同一块面板的两档**（2026-10-16 合并）。
 *
 * 定时扫描**没有 batch_id 可轮询**（它按时钟自己开始），所以这里只回答三个问题：
 * 现在开没开、上一次跑成什么样、下一次什么时候。真正的扫描进度仍然在上面那条里。
 *
 * 间隔存在后端 `server_settings` 表里（**不写配置文件** —— 配置优先级是
 * CLI > 环境变量 > config.json，界面代写文件会出现「看着成功了、重启没变化」），
 * 所以关掉浏览器、重启服务都照旧生效。
 */
function AutoScanPanel() {
  const load = useCallback(() => api.jobs.autoScan(), []);
  const { data, error, loading, reload } = useAsync(load, []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function setMinutes(minutes: number) {
    setBusy(true);
    setErr(null);
    try {
      await api.jobs.setAutoScan(minutes);
      reload();
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <div className="mt-4 border-t border-line pt-4">
        <p className="py-8 text-center text-nav text-ink-3">{error}</p>
      </div>
    );
  }
  if (loading || !data) {
    return (
      <div className="mt-4 border-t border-line pt-4">
        <p className="py-8 text-center text-nav text-ink-4">读取中…</p>
      </div>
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
    <div className="mt-4 border-t border-line pt-4">
      <Row
        label="定时扫描"
        hint="不做文件监听：到点自己扫一遍磁盘现状。已有扫描在跑时这一拍会跳过。"
      >
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {presets.map((preset) => {
            const active = data.interval_minutes === preset.minutes;
            return (
              <button
                key={preset.minutes}
                type="button"
                onClick={() => setMinutes(preset.minutes)}
                disabled={busy || active}
                className={[
                  'h-[30px] rounded-full px-3 text-xs transition-colors disabled:cursor-default',
                  active
                    ? 'bg-surface-press font-medium text-ink'
                    : 'text-ink-3 hover:bg-surface-hover hover:text-ink',
                ].join(' ')}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </Row>

      {err && <p className="mt-3 text-xs text-accent">{err}</p>}

      {/* 状态用两列 dl：标签定宽，值左对齐 —— 以前是「当前间隔：… / 上一次自动扫描：…」
          挨着排，读起来像一段话，而且「上一次自动扫描」那行的冒号后面可能直接换行。 */}
      <dl className="mt-3 grid grid-cols-[40px_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs leading-5">
        <dt className="text-ink-4">间隔</dt>
        <dd className="text-ink-2">
          {on ? `${data.interval_minutes} 分钟` : '已关闭'}
          {on && data.next_run_at !== null && (
            <span className="text-ink-4"> · 下一次 {fmtTime(data.next_run_at)}</span>
          )}
        </dd>
        <dt className="text-ink-4">上次</dt>
        <dd className={data.last_ok || data.last_finished_at === null ? 'text-ink-2' : 'text-accent'}>
          {data.last_finished_at === null ? (
            <span className="text-ink-4">还没跑过</span>
          ) : (
            <>
              {fmtTime(data.last_finished_at)}
              <span className="text-ink-4">{data.last_ok ? ' · 成功' : ' · 失败'}</span>
              {data.last_message && <div className="mt-0.5 text-ink-4">{data.last_message}</div>}
            </>
          )}
        </dd>
      </dl>
    </div>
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
