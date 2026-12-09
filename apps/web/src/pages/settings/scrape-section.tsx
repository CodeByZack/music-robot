import { useEffect, useState } from 'react';
import type { Job, ScrapeStatus, Song } from '@music-robot/core';
import { Progress, useJobPoll } from '@/components/job-progress.tsx';
import { Panel, PanelButton, PanelRow as Row, PanelAlert } from '@/components/panel.tsx';
import { useToast } from '@/components/toast.tsx';
import { Toggle } from '@/components/toggle.tsx';
import { api } from '@/lib/client.ts';
import { ScrapeBatches } from './scrape-batches.tsx';
import { setWriteFiles as setWriteFilesPref, useWriteFiles } from '@/lib/scrape-prefs.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';
import { LoadMore, usePagedList } from '@/lib/use-paged.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Button } from '@/components/button.tsx';
import { PlayGlyph } from '@/components/transport-icons.tsx';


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
  const [scrapeJob, setScrapeJob, resumeScrape] = useJobPoll('scrape');
  const writeFiles = useWriteFiles();
  const [ack, setAck] = useState(false); // 打开写入后还要再确认一次
  const [err, setErr] = useState<string | null>(null);

  // 「待刮削多少首」一直是由后端算好的（GET /api/library/stats 的 counts.scrape），
  // 只是前端从没读过它 —— 于是「扫描入库了 75 首」和「该刮削了」之间没有任何提示。
  // 2026-10-27：用户问到「扫描后会自动刮削吗」，才发现这个数字根本没露出来。
  const [tick, setTick] = useState(0);
  /** 点开哪个状态的歌曲列表（null = 收起）。 */
  const [listStatus, setListStatus] = useState<'pending' | 'done' | 'failed' | null>(null);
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
      // 409 = 已有一批在跑（切页面回来再点就会撞上）。接管它，别把错误糊到脸上。
      if (await resumeScrape()) {
        toast('已接管正在运行的刮削');
        return;
      }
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
            <PlayGlyph className="size-4" />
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
          <div className="flex items-start gap-3 border-b border-border/60 bg-secondary px-3 py-3 text-primary">
            <Checkbox
              id="ack"
              checked={ack}
              onCheckedChange={(v) => setAck(Boolean(v))}
              className="mt-0.5"
            />
            <label htmlFor="ack" className="cursor-pointer text-sm leading-5">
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
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 py-3">
          {/* 三个计数做成可点的筛选：数字之外还得能看见**是哪些歌**，
              否则「待刮削 1 首」这种就等于什么都没说。 */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {pending === null ? (
              <span className="text-sm text-muted-foreground">读取中…</span>
            ) : (
              <>
                <CountChip
                  label={`待刮削 ${pending}`}
                  active={listStatus === 'pending'}
                  onClick={() => setListStatus(listStatus === 'pending' ? null : 'pending')}
                />
                <CountChip
                  label={`已刮 ${done}`}
                  active={listStatus === 'done'}
                  onClick={() => setListStatus(listStatus === 'done' ? null : 'done')}
                />
                <CountChip
                  label={`失败 ${failed}`}
                  active={listStatus === 'failed'}
                  onClick={() => setListStatus(listStatus === 'failed' ? null : 'failed')}
                />
              </>
            )}
          </div>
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

        {listStatus && (
          <ScrapeSongList
            status={listStatus}
            onClose={() => setListStatus(null)}
            onChanged={() => {
              setListStatus(null);
              setTick((t) => t + 1);
            }}
          />
        )}
      </Panel>

      <ScrapeBatches refreshKey={tick} runningId={scrapeJob?.batch_id ?? null} />
    </>
  );
}

/** 一颗可点的计数（点开 = 看这些歌）。 */
function CountChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={[
        'rounded-md border px-3 py-1.5 text-xs transition-colors',
        active
          ? 'border-border bg-secondary text-foreground'
          : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground',
      ].join(' ')}
    >
      {label}
    </button>
  );
}

/**
 * 某个刮削状态下的歌曲列表。
 *
 * 为什么要有：卡片上只有「待刮削 1 首」这种数字，用户根本不知道是哪首 ——
 * 也就没法判断「是不是我自己传的那首被漏了」。这里按状态列出歌名/歌手/专辑，
 * 滚到底自动加载更多（和音乐库同一个 usePagedList）。
 */
function ScrapeSongList({
  status,
  onClose,
  onChanged,
}: {
  status: ScrapeStatus;
  onClose: () => void;
  /** 改完状态后让外面刷新计数（列表自己会 reload）。 */
  onChanged: () => void;
}) {
  // 手动改状态：一次只处理一行，避免连点把状态来回改
  const [busyId, setBusyId] = useState<number | null>(null);
  const toast = useToast();

  async function mark(id: number, next: ScrapeStatus) {
    setBusyId(id);
    try {
      await api.library.setScrapeStatus(id, next);
      toast(next === 'done' ? '已标为已刮削' : '已放回待刮削');
      onChanged();
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setBusyId(null);
    }
  }

  const { items, total, initialLoading, loadingMore, hasMore, error, loadMore } = usePagedList<Song>(
    (p) => api.library.list({ page: p, page_size: 50, scrape_status: status }),
    [status],
  );

  return (
    <div className="border-t border-border/60 pt-3">
      <div className="mb-2 flex items-center gap-3">
        <span className="text-sm text-muted-foreground">
          {status === 'pending' ? '待刮削' : status === 'done' ? '已刮削' : '刮削失败'} ·{' '}
          {total} 首
        </span>
        <span className="flex-1" />
        <PanelButton onClick={onClose}>收起</PanelButton>
      </div>
      {error && <PanelAlert>{error}</PanelAlert>}
      {!initialLoading ? (
        <p className="py-3 text-sm text-foreground/40">这个状态下没有歌。</p>
      ) : (
        <div>
          {items.map((s) => (
            <div
              key={s.id}
              className="flex items-center gap-3 border-b border-border/60 py-2 text-sm last:border-b-0 hover:bg-accent"
            >
              <a href={'/songs/' + s.id + '/edit'} className="min-w-0 flex-1 truncate text-foreground hover:underline">
                {s.title}
              </a>
              <span className="w-[160px] shrink-0 truncate text-foreground/40">{s.artists}</span>
              <span className="w-[140px] shrink-0 truncate text-foreground/40">{s.album ?? '—'}</span>
              <span className="w-[56px] shrink-0 text-right text-xs text-foreground/40">
                {s.format ?? '—'}
              </span>
              <span className="w-[132px] shrink-0 text-right">
                {/* 「这首不用刮」—— 有些歌本来就刮不到，永远挂在待刮削里只会让数字失真 */}
                {status === 'done' ? (
                  <RowAction
                    label="放回待刮削"
                    onClick={() => mark(s.id, 'pending')}
                    busy={busyId === s.id}
                  />
                ) : (
                  <RowAction
                    label="标为已刮削"
                    onClick={() => mark(s.id, 'done')}
                    busy={busyId === s.id}
                  />
                )}
              </span>
            </div>
          ))}
        </div>
      )}
      <LoadMore
        hasMore={hasMore}
        loading={loadingMore}
        remaining={total - items.length}
        onLoad={loadMore}
      />
    </div>
  );
}

/** 列表里那颗小操作按钮（「标为已刮削」/「放回待刮削」）。 */
function RowAction({
  label,
  onClick,
  busy,
}: {
  label: string;
  onClick: () => void;
  busy: boolean;
}) {
  return (
    <Button type="button" onClick={onClick} disabled={busy} variant="secondary">
      {busy ? '处理中…' : label}
    </Button>
  );
}
