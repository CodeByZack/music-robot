import { useCallback, useState } from 'react';
import type { Job, LibraryRoot, LibraryStats } from '@music-robot/core';
import { Progress, useJobPoll } from '@/components/job-progress.tsx';
import { Panel, PanelRow as Row, PanelAlert, PanelState, Tag } from '@/components/panel.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 设置 → 音乐库（**仅 admin 可见**）。
 *
 * 这一节只剩两件事：
 *   1. **文件在哪** —— 库根路径，可增删、改完立即生效；
 *   2. 怎么把新文件**扫进来** —— 手动扫一次 + 定时自动扫（同一块面板的两档）。
 *
 * 「刮削」（写不写文件、什么时候刮）2026-10-16 搬去了它自己的分节 —— 它和「插件」
 * 是同一件事的两半（插件决定抓什么、这个开关决定结果落哪），放在这里只会让人来回跳。
 *
 * 2026-11-05 晚：删掉三段解释。库根那一块原来写着「数据库是权威 / 环境变量只在首次
 * 种子时生效 / 改动立即生效但文件不会自己进来」—— 三句全留着，用户要先读完才知道
 * 输入框在哪。现在只留**决定用户下一步做什么**的两句：库根谁说了算、改完还要再扫一次。
 */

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
  const damaged = !root.readable || root.nested_in !== null;
  return (
    <div className="border-b border-line-weak py-3.5 last:border-b-0">
      <div className="flex items-center gap-2.5">
        <span className="w-9 shrink-0 text-cap text-ink-4">根 {index + 1}</span>
        <code className="min-w-0 flex-1 truncate font-mono text-note text-ink" title={root.path}>
          {root.path}
        </code>
        {/* 正常的一根不挂徽标（「可读」是常态，不是信息）；只有出问题才在路径后面点一下。 */}
        {!root.readable && <Tag tone="accent">读不到</Tag>}
        {root.nested_in && <Tag tone="accent">嵌套</Tag>}
        <button
          type="button"
          onClick={onRemove}
          disabled={busy}
          className="h-8 shrink-0 rounded-full bg-surface px-3 text-note text-ink-2 transition-colors hover:bg-surface-hover disabled:opacity-40"
        >
          移除
        </button>
      </div>
      {/* 只有出问题时才有第二行 —— 正常的一根就是一行，列表才读得快。 */}
      {damaged && (
        <div className="mt-1.5 space-y-1 pl-[46px] text-cap leading-5 text-ink-4">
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
 * 「曲库路径」面板 —— **可增删，改完立即生效**（2026-10-16 起）。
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
  const fromDb = stats.roots_source === 'database';
  const paths = stats.roots.map((r) => r.path);

  /** 一次改动 = 发**全量**列表（后端就是这么定的：增量要处理「删的是哪一条」的歧义）。 */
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
      hint="新增或移除立即生效，不用重启 —— 但文件不会自己进来，要再跑一次「扫描」。"
    >
      {stats.roots.length === 0 ? (
        <PanelState>还没有配置库根。</PanelState>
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

      {err && <PanelAlert>{err}</PanelAlert>}

      <div className="flex flex-wrap items-center gap-2 pt-3.5 pb-1">
        <input
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
          placeholder="/Volumes/外接盘/Music"
          spellCheck={false}
          disabled={busy}
          className="h-9 min-w-[220px] flex-1 rounded-md bg-black/30 px-3 font-mono text-note text-ink outline-none placeholder:text-ink-4 focus:ring-1 focus:ring-accent"
        />
        <button
          type="button"
          onClick={() => save([...paths, extra.trim()])}
          disabled={busy || extra.trim() === ''}
          className="h-9 shrink-0 rounded-full bg-surface px-4 text-nav text-ink-2 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          添加
        </button>
      </div>

      {/* 这一行是给「我改了 .env 怎么没反应」准备的答案。以前它是一段三句的正文。 */}
      <p className="pb-1 text-cap leading-5 text-ink-4">
        {fromDb ? (
          <>库根由<b>数据库</b>管理 —— 环境变量与 config.json 已经不再生效。</>
        ) : (
          <>
            库根目前来自<b>配置文件 / 环境变量</b>（<code className="font-mono">MR_LIBRARY_ROOTS</code>
            ）；在这里改过之后由数据库接管。
          </>
        )}
      </p>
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

      <Panel title="扫描">
        <Row
          label="立即扫描一次"
          hint="只读文件，不改内容；新进来的歌一律先算「待刮削」。"
        >
          <button
            onClick={startScan}
            disabled={scanJob?.status === 'running'}
            className="h-9 rounded-full bg-surface px-3.5 text-nav transition-colors hover:bg-surface-hover disabled:opacity-40"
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
        <PanelState tone="bad">{error}</PanelState>
      </div>
    );
  }
  if (loading || !data) {
    return (
      <div className="mt-4 border-t border-line pt-4">
        <PanelState>读取中…</PanelState>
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
      <Row label="定时扫描" hint="到点扫一遍磁盘现状；已有扫描在跑时，这一拍跳过。">
        <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-surface p-0.5 max-[700px]:w-full max-[700px]:basis-full">
          {presets.map((preset) => {
            const active = data.interval_minutes === preset.minutes;
            return (
              <button
                key={preset.minutes}
                type="button"
                onClick={() => setMinutes(preset.minutes)}
                disabled={busy || active}
                className={[
                  'h-8 rounded-md px-3 text-note transition-colors disabled:cursor-default',
                  active ? 'bg-accent font-medium text-white' : 'text-ink-3 hover:text-ink',
                ].join(' ')}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </Row>

      {err && <p className="mt-3 text-note text-accent">{err}</p>}

      {/* 状态两行：标签定宽、值左对齐。以前是「当前间隔：… / 上一次自动扫描：…」挨着排，
          读起来像一段话；而「上一次」后面那串扫描统计还会折成两三行。 */}
      <div className="space-y-1 pt-3.5 text-note leading-5">
        <div className="flex gap-3">
          <span className="w-9 shrink-0 text-ink-4">间隔</span>
          <span className="min-w-0 flex-1 text-ink-2">
            {on ? `${data.interval_minutes} 分钟` : '已关闭'}
            {on && data.next_run_at !== null && (
              <span className="text-ink-4"> · 下一次 {fmtTime(data.next_run_at)}</span>
            )}
          </span>
        </div>
        <div className="flex gap-3">
          <span className="w-9 shrink-0 text-ink-4">上次</span>
          <span className="min-w-0 flex-1">
            {data.last_finished_at === null ? (
              <span className="text-ink-4">还没跑过</span>
            ) : (
              <>
                <span className={data.last_ok ? 'text-ink-2' : 'text-accent'}>
                  {fmtTime(data.last_finished_at)} · {data.last_ok ? '成功' : '失败'}
                </span>
                {data.last_message && (
                  // 一行放不下就折两行，再多就截断 —— 那串「新增 0，跳过 75，…」是给排查用的
                  <span className="mt-0.5 line-clamp-2 text-cap leading-5 text-ink-4" title={data.last_message}>
                    {data.last_message}
                  </span>
                )}
              </>
            )}
          </span>
        </div>
      </div>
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
