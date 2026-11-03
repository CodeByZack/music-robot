import { useEffect, useState } from 'react';
import type { Job } from '@music-robot/core';
import { Progress, useJobPoll } from '@/components/job-progress.tsx';
import { Panel } from '@/components/panel.tsx';
import { api } from '@/lib/client.ts';
import { setWriteFiles as setWriteFilesPref, useWriteFiles } from '@/lib/scrape-prefs.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 设置 → 刮削（**仅 admin**）：把插件的抓取结果落到哪一档。
 *
 * 2026-10-16 从「音乐库」搬出来。理由是它和「插件」本来就是同一件事的两半 ——
 * 插件决定**抓什么**，这个开关决定**结果落哪**（只入库 / 直接改写文件）。分在两个
 * 分节里，改一次设置要来回跳。设置页把这两块渲染在同一个「刮削」条目下。
 *
 * ⚠️ 「写入文件」默认**关**（安全的一档），打开后还要再勾一次确认 —— 刮削改写原文件、
 * 没有备份、不能撤销。这档是**全局共享**的（`lib/scrape-prefs.ts`），曲目表里每行
 * 「重新刮削」读的是同一个值，否则两处语义不同、用户没法解释。
 */
export function ScrapeSection() {
  const [scrapeJob, setScrapeJob] = useJobPoll();
  const writeFiles = useWriteFiles();
  const [ack, setAck] = useState(false); // 打开写入后还要再确认一次
  const [err, setErr] = useState<string | null>(null);

  // 「待刮削多少首」一直是由后端算好的（GET /api/library/stats 的 counts.scrape），
  // 只是前端从没读过它 —— 于是「扫描入库了 75 首」和「该刮削了」之间没有任何提示。
  // 2026-10-27：用户问到「扫描后会自动刮削吗」，才发现这个数字根本没露出来。
  const [tick, setTick] = useState(0);
  const { data: stats } = useAsync(() => api.library.stats(), [tick]);
  const { data: auto } = useAsync(() => api.jobs.autoScan(), [tick]);
  const { data: logs } = useAsync(() => api.jobs.scrapeLogs({ limit: 100 }), [tick]);
  const [afterScan, setAfterScan] = useState<boolean | null>(null);
  useEffect(() => {
    if (auto) setAfterScan(auto.after_scan);
  }, [auto]);

  async function toggleAfterScan() {
    if (!auto || afterScan === null) return;
    const next = !afterScan;
    setAfterScan(next); // 先切，失败再回滚
    try {
      await api.jobs.setAutoScan(auto.interval_minutes, next);
    } catch (e) {
      setAfterScan(!next);
      setErr(messageOf(e));
    }
  }
  const pending = stats ? stats.counts.scrape.pending : null;
  const done = stats ? stats.counts.scrape.done : 0;
  const failed = stats ? stats.counts.scrape.failed : 0;

  // 一批跑完就重读一次计数（否则跑完了数字还停在开始前）
  const status = scrapeJob?.status;
  useEffect(() => {
    if (status && status !== 'running') setTick((t) => t + 1);
  }, [status]);

  /** 强制重刮全部：不看状态，连 done 的也重来（用于回填 / 换逻辑后重跑）。 */
  async function startScrapeAll() {
    setErr(null);
    try {
      const acc = await api.jobs.startScrape({ mode: 'all', write_files: false });
      setScrapeJob({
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
      });
    } catch (e) {
      setErr(messageOf(e));
    }
  }

  /** 只重刮 failed 的歌（比「全部」安全：不动已经刮好的）。 */
  async function startScrapeFailed() {
    setErr(null);
    try {
      const acc = await api.jobs.startScrape({ mode: 'failed', write_files: false });
      setScrapeJob({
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
      });
    } catch (e) {
      setErr(messageOf(e));
    }
  }

  async function startScrape() {
    setErr(null);
    try {
      const acc = await api.jobs.startScrape({ write_files: writeFiles });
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
      const first = await api.jobs.scrape(acc.batch_id);
      setScrapeJob({ ...job, ...first });
    } catch (e) {
      setErr(messageOf(e));
    }
  }

  return (
    <Panel title="刮削">
      {err && (
        <p className="mb-4 rounded-md bg-accent-soft px-4 py-3 text-note text-accent">{err}</p>
      )}
      {/* 这个开关**真的有用** —— 后端 POST /api/scrape 支持 write_files。
          以前只能在界面上拦一道，拦不住写入本身。 */}
      <label className="flex cursor-pointer items-center gap-3">
        <span
          onClick={() => {
            setWriteFilesPref(!writeFiles);
            setAck(false); // 换档位就把确认清掉，别让上一次的勾选顺延到更危险的那档
          }}
          className={[
            'relative h-[23px] w-10 shrink-0 rounded-full transition-colors',
            writeFiles ? 'bg-accent' : 'bg-white/16',
          ].join(' ')}
        >
          <span
            className={[
              'absolute top-[3px] left-[3px] size-[17px] rounded-full bg-ink transition-transform',
              writeFiles ? 'translate-x-[17px]' : '',
            ].join(' ')}
          />
        </span>
        <span className="min-w-0">
          <span className="text-nav">把刮削结果写入音乐文件</span>
          <br />
          <span className="text-xs text-ink-3">
            {writeFiles
              ? '会直接覆盖原文件标签，没有备份、不能撤销'
              : '只更新数据库，一个字节都不碰你的文件'}
          </span>
        </span>
      </label>

      {writeFiles && (
        <div className="mt-3.5 flex items-start gap-3 rounded-md bg-accent-soft px-4 py-3 leading-[18px] text-accent">
          <input
            id="ack"
            type="checkbox"
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            className="mt-0.5 shrink-0 accent-accent"
          />
          <label htmlFor="ack" className="cursor-pointer text-note">
            我确认要覆盖原文件。建议先关掉这个开关跑一次「只入库」看看结果，
            确认插件写出来的标签是你要的，再打开它。
          </label>
        </div>
      )}

      {/* 扫描结束后自动刮削：开关存在 server_settings 里，跟扫描间隔一样是「库里的配置」。 */}
      <div className="mt-4 flex items-start gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={afterScan === true}
          aria-label="扫描结束后自动刮削"
          onClick={toggleAfterScan}
          disabled={afterScan === null}
          className={[
            'relative mt-0.5 h-[23px] w-10 shrink-0 rounded-full transition-colors disabled:opacity-40',
            afterScan ? 'bg-accent' : 'bg-white/16',
          ].join(' ')}
        >
          <span
            className={[
              'absolute top-[3px] left-[3px] size-[17px] rounded-full bg-ink transition-transform',
              afterScan ? 'translate-x-[17px]' : '',
            ].join(' ')}
          />
        </button>
        <span className="min-w-0">
          <span className="text-nav">扫描结束后自动刮削</span>
          <br />
          <span className="text-xs text-ink-3">
            新入库的歌自动补全标签。只写数据库，一个字节都不碰你的文件。
          </span>
        </span>
      </div>

      <div className="mt-4 text-nav text-ink-3">
        {pending === null
          ? '读取中…'
          : pending === 0
            ? `没有待刮削的歌（已刮 ${done} · 失败 ${failed}）`
            : `待刮削 ${pending} 首 · 已刮 ${done} · 失败 ${failed}`}
      </div>

      <div className="mt-2.5 flex flex-wrap gap-2.5">
        <button
          type="button"
          onClick={startScrape}
          disabled={(writeFiles && !ack) || scrapeJob?.status === 'running' || pending === 0}
          className="h-[34px] rounded-full bg-accent px-4 text-nav font-medium text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {scrapeJob?.status === 'running'
            ? '刮削中…'
            : writeFiles
              ? '开始刮削并写入文件'
              : '开始刮削（只入库）'}
        </button>

        <button
          type="button"
          onClick={startScrapeAll}
          disabled={scrapeJob?.status === 'running'}
          className="h-[34px] rounded-full bg-surface px-4 text-nav text-ink-2 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          强制重刮全部
        </button>

        <button
          type="button"
          onClick={startScrapeFailed}
          disabled={scrapeJob?.status === 'running' || failed === 0}
          className="h-[34px] rounded-full bg-surface px-4 text-nav text-ink-2 transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          只重刮失败项{failed > 0 ? `（${failed}）` : ''}
        </button>
      </div>

      <p className="mt-2 text-xs text-ink-3">
        强制重刮会跳过「只看待刮削」的限制，把**所有歌**重来一遍（只入库，不动文件）。
        换过刮削规则、想回填封面或歌词时用它。
      </p>

      {scrapeJob && <Progress job={scrapeJob} />}

      {logs && logs.items.length > 0 && (
        <details className="mt-4 rounded-md bg-surface px-4 py-3">
          <summary className="cursor-pointer text-nav text-ink-2">
            最近刮削记录（{logs.count}）
          </summary>
          <ul className="mt-3 space-y-1.5">
            {logs.items.map((l) => (
              <li key={l.batch_id + l.song_id + l.created_at} className="text-xs">
                <span className={l.outcome === 'done' ? 'text-ink-4' : 'text-accent'}>
                  {l.outcome === 'done' ? '✅' : '❌'}
                </span>{' '}
                <span className="text-ink-2">{l.title ?? '#' + l.song_id}</span>
                {l.artists && <span className="text-ink-4"> · {l.artists}</span>}
                {l.plugin && (
                  <span className="text-ink-4">
                    {' · '}{l.plugin}
                    {l.confidence != null ? ` ${l.confidence.toFixed(2)}` : ''}
                  </span>
                )}
                {typeof l.detail.changes === 'string' && l.detail.changes && (
                  <span className="mt-0.5 block pl-5 text-ink-3">{l.detail.changes}</span>
                )}
                {Array.isArray(l.detail.attempts) && l.detail.attempts.length > 0 && (
                  <span className="mt-0.5 block pl-5 text-ink-4">
                    {'过程：'}{(l.detail.attempts as string[]).join('；')}
                  </span>
                )}
                {l.detail.error && (
                  <span className="mt-0.5 block pl-5 text-ink-4">{l.detail.error}</span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}
