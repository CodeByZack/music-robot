import { useEffect, useState } from 'react';
import type { Job } from '@music-robot/core';
import { Progress, useJobPoll } from '@/components/job-progress.tsx';
import { Panel, PanelButton, PanelRow as Row, PanelAlert } from '@/components/panel.tsx';
import { useToast } from '@/components/toast.tsx';
import { Toggle } from '@/components/toggle.tsx';
import { api } from '@/lib/client.ts';
import { ScrapeBatches } from './scrape-batches.tsx';
import { setWriteFiles as setWriteFilesPref, useWriteFiles } from '@/lib/scrape-prefs.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 设置 → 刮削（**仅 admin**）：把插件的抓取结果落到哪一档。
 *
 * 2026-10-16 从「音乐库」搬出来。理由是它和「插件」本来就是同一件事的两半 ——
 * 插件决定**抓什么**，这个开关决定**结果落哪**（只入库 / 直接改写文件）。
 *
 * 2026-11-05 晚：原来这一块叫「刮削」，而页面标题也叫「刮削」，进来先看见两个同样的
 * 大字。现在叫「运行方式」，只装三个开关和三个动作；批次列表搬到自己的「批次」面板。
 * 那三段解释（写入文件的后果、强制重刮是什么）压进对应的 switch / 按钮的说明里 ——
 * 需要时看得见，不需要时不占版面。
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
  const [afterScan, setAfterScan] = useState<boolean | null>(null);
  const toast = useToast();
  useEffect(() => {
    if (auto) setAfterScan(auto.after_scan);
  }, [auto]);

  /** 换档位就把确认清掉 —— 别让上一次的勾选顺延到更危险的那档。 */
  function setWrite(next: boolean) {
    setWriteFilesPref(next);
    setAck(false);
    toast(next ? '之后的刮削会写入音乐文件' : '之后的刮削只改数据库');
  }

  async function toggleAfterScan() {
    if (!auto || afterScan === null) return;
    const next = !afterScan;
    setAfterScan(next); // 先切，失败再回滚
    try {
      await api.jobs.setAutoScan(auto.interval_minutes, next);
      toast(next ? '扫描结束后会自动刮削' : '扫描结束后不再自动刮削');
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

  /** 起一批并立刻拉一次（进度条要有分母）。 */
  async function start(kind: 'pending' | 'all' | 'failed') {
    setErr(null);
    try {
      const acc =
        kind === 'pending'
          ? await api.jobs.startScrape({ write_files: writeFiles })
          : await api.jobs.startScrape({ mode: kind, write_files: false });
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
      const first = kind === 'pending' ? await api.jobs.scrape(acc.batch_id) : null;
      setScrapeJob(first ? { ...job, ...first } : job);
      toast(
        kind === 'pending'
          ? '已开始刮削'
          : kind === 'all'
            ? '已开始重刮全部（只入库）'
            : '已开始重刮失败项',
      );
    } catch (e) {
      setErr(messageOf(e));
    }
  }

  return (
    <>
      {err && <PanelAlert>{err}</PanelAlert>}

      <Panel
        title="刮削"
        hint="把插件抓到的结果落到库里 —— 先跑一次「只入库」，确认没问题再考虑写文件。"
        actions={
          <PanelButton
            onClick={() => start('pending')}
            disabled={(writeFiles && !ack) || scrapeJob?.status === 'running' || pending === 0}
          >
            <svg className="ico-sm" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
              <path d="M5 3.5v9L13 8z" />
            </svg>
            {scrapeJob?.status === 'running'
              ? '刮削中…'
              : writeFiles
                ? '刮削并写入文件'
                : '开始刮削'}
          </PanelButton>
        }
      >
        {/* 这个开关**真的有用** —— 后端 POST /api/scrape 支持 write_files。
            以前只能在界面上拦一道，拦不住写入本身。 */}
        <Row
          label="把刮削结果写入音乐文件"
          hint={
            writeFiles
              ? '会直接覆盖原文件的标签，没有备份、不能撤销。'
              : '只更新数据库，一个字节都不碰你的文件。'
          }
          onClick={() => setWrite(!writeFiles)}
        >
          <Toggle
            checked={writeFiles}
            onChange={setWrite}
            label="把刮削结果写入音乐文件"
          />
        </Row>

        {writeFiles && (
          <div className="flex items-start gap-3 border-b border-line-weak bg-accent-soft px-3 py-3 text-accent">
            <input
              id="ack"
              type="checkbox"
              checked={ack}
              onChange={(e) => setAck(e.target.checked)}
              className="mt-0.5 shrink-0 accent-accent"
            />
            <label htmlFor="ack" className="cursor-pointer text-note leading-5">
              我确认覆盖原文件。建议先关掉这个开关跑一次「只入库」，确认插件写出来的标签是你要的。
            </label>
          </div>
        )}

        <Row
          label="扫描结束后自动刮削"
          hint="新入库的歌自动补全标签；同样只写数据库。"
          onClick={toggleAfterScan}
        >
          <Toggle
            checked={afterScan === true}
            disabled={afterScan === null}
            onChange={toggleAfterScan}
            label="扫描结束后自动刮削"
          />
        </Row>

        {/* 计数在左、两个「重来一遍」的次操作在右。主操作已经上到卡头了 ——
            一屏里只留一颗实心按钮，和「音乐库」那节同一个规矩。 */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 py-3">
          <span className="min-w-0 flex-1 text-note text-ink-3">
            {pending === null
              ? '读取中…'
              : pending === 0
                ? `没有待刮削的歌（已刮 ${done} · 失败 ${failed}）`
                : `待刮削 ${pending} 首 · 已刮 ${done} · 失败 ${failed}`}
          </span>
          <div className="flex flex-wrap justify-end gap-2">
            <PanelButton
              onClick={() => start('all')}
              disabled={scrapeJob?.status === 'running'}
              title="不看状态，把全部歌曲重刮一遍（只入库，不动文件）"
            >
              强制重刮全部
            </PanelButton>
            <PanelButton
              onClick={() => start('failed')}
              disabled={scrapeJob?.status === 'running' || failed === 0}
              title="只重刮上次失败的歌，不动已经刮好的"
            >
              只重刮失败项{failed > 0 ? `（${failed}）` : ''}
            </PanelButton>
          </div>
        </div>

        {scrapeJob && <Progress job={scrapeJob} />}
      </Panel>

      <ScrapeBatches refreshKey={tick} runningId={scrapeJob?.batch_id ?? null} />
    </>
  );
}
