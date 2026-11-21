/**
 * 「同步到文件」弹窗 —— 把**数据库里的值**写进文件标签（TIT2 / TALB / APIC …）。
 *
 * 2026-11-06 之前它是编辑页右侧一条常驻面板。用户的要求是：
 * 「写到文件只作为一个功能入口，点完了弹一个弹窗出来，显示预览改动，
 * 用户确认了就可以写入 —— 就是一个二次确认弹窗就行。」
 *
 * 所以现在：**入口是顶栏一颗按钮，点开即自动预览**，弹窗里只看「要改什么」，
 * 底部一颗「写入文件」。原来的「先点预览差异、再点写入」两道闸收成了一道 ——
 * 弹窗本身就是那道闸（你看完才点确认）。
 *
 * 仍然**不可撤销**（`atomic_replace`：copy → tmp → verify → rename），所以：
 *   * 默认勾上「写入前备份 .bak」；
 *   * 数据库里为空、文件里有值的字段**会**被清空（2026-11-15 起；以前跳过，
 *     结果「删掉流派」永远写不回文件）。只限数据库真有列的字段，作曲/注释不动；
 *   * 只列「数据库 → 文件」的差异，其余一概不碰。
 */
import { useEffect } from 'react';
import type { TagDiff, TagPatchResult } from '@music-robot/core';
import { Dialog } from '@/components/dialog.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';

/** diff 的 key（后端 `diff_fields` 产出的英文名）→ 界面标签。 */
export const FIELD_LABEL: Record<string, string> = {
  title: '标题',
  artist: '歌手',
  artists: '歌手',
  album: '专辑',
  albumArtist: '专辑艺术家',
  album_artist: '专辑艺术家',
  track: '音轨',
  trackTotal: '音轨总数',
  disc: '碟号',
  discTotal: '碟号总数',
  year: '年份',
  genre: '流派',
  genres: '流派',
  composer: '作曲',
  composers: '作曲',
  comment: '注释',
  lyrics: '歌词',
  lyricsTimed: '同步歌词',
  cover: '封面',
};

export type SyncState = 'unpreviewed' | 'stale' | 'ready';

/**
 * 由「预览新不新鲜」推出状态 —— **唯一一处**算这个的地方。
 *
 * 特意**不**在预览之前判断「有没有差异」：那要在前端再算一遍 diff，
 * 和读文件的引擎各算一遍，两套口径迟早打架。规则是「先预览，再决定写不写」，
 * 预览本身就是那个权威答案（`changed`）。
 */
export function syncStateOf(fresh: boolean, preview: TagPatchResult | null): SyncState {
  if (preview === null) return 'unpreviewed';
  return fresh ? 'ready' : 'stale';
}

/** 改动条数（封面单独算一条：引擎的 diff 只比张数，换封面是 1 → 1、没有 diff 行）。 */
export function changeCount(preview: TagPatchResult | null): number {
  if (!preview) return 0;
  return preview.diffs.length + (preview.cover_op ? 1 : 0);
}

/**
 * 一行「仅存在于文件里」的字段。
 *
 * 数据库没有这些列，所以这一页改不了它们的值 —— 但可以勾「清空」，
 * 写文件时把它们从标签里删掉（推广词最常出现在注释里）。
 */
export interface FileOnlyField {
  /** 写文件用的字段名（composers / comment / track_total / disc_total） */
  key: string;
  label: string;
  value: string;
}

/**
 * 长文本（歌词动辄上千字）**不整段铺开** —— 一行里塞两段歌词只会得到一堆省略号。
 * 超过 60 字就压成「开头一段…（1316 字）」，鼠标悬停看全文。
 */
function short(value: string): string {
  if (value.length <= 60) return value;
  return `${value.slice(0, 28)}…（${value.length} 字）`;
}

function DiffRow({ label, before, after }: { label: string; before: string; after: string }) {
  return (
    <div className="flex items-baseline gap-3 border-b border-border/60 py-2 last:border-b-0">
      <span className="w-[84px] shrink-0 text-xs text-foreground/40">{label}</span>
      <span className="min-w-0 flex-1 truncate text-sm text-foreground/40 line-through" title={before}>
        {short(before)}
      </span>
      <span className="shrink-0 text-foreground/40">→</span>
      <span className="min-w-0 flex-1 truncate text-sm text-primary" title={after}>
        {short(after)}
      </span>
    </div>
  );
}

export function SyncDialog({
  blocked,
  state,
  preview,
  busy,
  backup,
  onBackup,
  onPreview,
  onWrite,
  onClose,
  notice,
  failure,
  fileOnly,
  clears,
  onToggleClear,
}: {
  blocked: string | null;
  state: SyncState;
  preview: TagPatchResult | null;
  busy: boolean;
  backup: boolean;
  onBackup: (v: boolean) => void;
  onPreview: () => void;
  onWrite: () => void;
  onClose: () => void;
  notice: string | null;
  failure: string | null;
  fileOnly: FileOnlyField[];
  /** 已勾选「清空」的字段名 */
  clears: string[];
  onToggleClear: (key: string) => void;
}) {
  const count = changeCount(preview);
  const ready = state === 'ready';

  // 打开就自动预览一次：用户点「同步到文件」想看的就是「到底要改什么」，
  // 再让他点一次「预览差异」属于多一道没必要的门。
  useEffect(() => {
    if (!blocked && preview === null && !busy) onPreview();
    // 只在「刚打开、还没有预览」时跑一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const body = blocked ? (
    <p className="rounded-lg bg-muted/60 px-3 py-2.5 text-sm leading-5 text-muted-foreground">{blocked}</p>
  ) : !preview ? (
    <p className="py-6 text-center text-sm text-foreground/40">{failure ?? '正在读取文件里的标签…'}</p>
  ) : !preview.changed ? (
    <p className="py-6 text-center text-sm text-foreground/40">文件和数据库已经一致，没有要写的字段。</p>
  ) : (
    <div>
      {preview.diffs.map((d: TagDiff) => (
        <DiffRow key={d.key} label={FIELD_LABEL[d.key] ?? d.key} before={d.before} after={d.after} />
      ))}
      {/* 封面单独一行的原因：引擎的 diff 只比**张数**，换一张封面是新旧都是 1 张、
          diffs 里根本没有这一行。不单独显示的话，只换封面的场景会是一片空白。
          ⚠️ 但**待写的封面已经算进这次预览里**（runSync 把它一起发过去了），
          所以有 pendingCover 时不再画 cover_op —— 否则「封面」会出现两行。 */}
      {preview.cover_op && (
        <DiffRow
          label="封面"
          before={preview.cover_op === 'remove' ? '原有封面' : '原封面'}
          after={preview.cover_op === 'remove' ? '移除' : '换成数据库里那张'}
        />
      )}
    </div>
  );

  return (
    <Dialog title="同步到文件" onClose={onClose} width={640}>
      <div className="px-5 py-4">
        <p className="text-xs leading-5 text-foreground/40">
          把数据库里的值写进文件标签。<b className="font-medium text-primary">不可撤销</b>
          —— 数据库里为空的字段会从文件里清掉（下面能看到每一处）。
        </p>

        <div className="mt-3 max-h-[46vh] overflow-auto">{body}</div>

        {fileOnly.length > 0 && (
          <div className="mt-3 border-t border-border/60 pt-3">
            <div className="mb-1 text-xs tracking-[.16em] text-foreground/40 uppercase">仅存在于文件（数据库没有这些字段）</div>
            <div className="flex flex-col gap-1 text-xs text-foreground/40">
              {fileOnly.map((f) => (
                <label key={f.key} className="flex cursor-pointer items-baseline gap-2">
                  <Checkbox
                    checked={clears.includes(f.key)}
                    onCheckedChange={() => onToggleClear(f.key)}
                    className="shrink-0"
                  />
                  <span className="w-[64px] shrink-0">{f.label}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground" title={f.value}>
                    {short(f.value)}
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}

        {failure && !blocked && (
          <p className="mt-3 rounded-md bg-secondary px-3 py-2 text-xs leading-4 text-primary">
            {failure}
          </p>
        )}
        {notice && (
          <p className="mt-3 rounded-md bg-muted/60 px-3 py-2 text-xs leading-4 text-foreground/70">{notice}</p>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-border/60 pt-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground/70">
            <Checkbox
              checked={backup}
              onCheckedChange={(v) => onBackup(Boolean(v))}
            />
            写入前备份 .bak
          </label>
          <span className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full px-4 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            关闭
          </button>
          <button
            type="button"
            // 必须先有「对应当前差异的预览」才能写
            disabled={busy || !ready || !preview?.changed || blocked !== null}
            onClick={onWrite}
            className="h-9 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? '写入中…' : preview?.applied ? '已写入' : `写入文件${count > 0 ? ` (${count})` : ''}`}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
