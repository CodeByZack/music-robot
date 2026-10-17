import { useState } from 'react';
import type { Job } from '@music-robot/core';
import { Progress, useJobPoll } from '@/components/job-progress.tsx';
import { Panel } from '@/components/panel.tsx';
import { api } from '@/lib/client.ts';
import { setWriteFiles as setWriteFilesPref, useWriteFiles } from '@/lib/scrape-prefs.ts';
import { messageOf } from '@/lib/session.tsx';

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

      <div className="mt-4 flex flex-wrap gap-2.5">
        <button
          type="button"
          onClick={startScrape}
          disabled={(writeFiles && !ack) || scrapeJob?.status === 'running'}
          className="h-[34px] rounded-full bg-accent px-4 text-nav font-medium text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {scrapeJob?.status === 'running'
            ? '刮削中…'
            : writeFiles
              ? '开始刮削并写入文件'
              : '开始刮削（只入库）'}
        </button>
      </div>
      {scrapeJob && <Progress job={scrapeJob} />}
    </Panel>
  );
}
