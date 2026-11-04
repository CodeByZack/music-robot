/**
 * 「同步到文件」面板 —— 把**数据库里的值**写进文件标签（TIT2 / TALB / APIC …）。
 *
 * ## 为什么它和「保存」分成两个动作
 *
 * 数据库是应用层的真相：列表 / 详情 / 搜索读的都是它，改完立刻生效、随时能改回来。
 * 文件是**另一层**：写进去就覆盖原文件（`atomic_replace`：copy → tmp → verify → rename，
 * 没有备份、不可撤销）。一个日常动作和一个不可撤销动作不能共用一个按钮。
 *
 * ## 为什么这里仍然要「预览 → 写入」两道闸
 *
 * 因为不可撤销。`dry_run` 恰好能把「哪些字段、从什么改成什么」算出来，
 * 先看清楚再写，才不至于拿原文件当草稿纸。
 *
 * ## 四态
 *
 * | 状态 | 含义 |
 * |---|---|
 * | `noChanges` | 数据库和文件已经一致，没什么可同步的 |
 * | `unpreviewed` | 有差异，还没点过「预览差异」 |
 * | `stale` | 预览过、之后数据库又改了（预览作废） |
 * | `ready` | 预览对应当前差异，可以写 |
 */
import type { TagDiff, TagPatchResult } from '@music-robot/core';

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

function DiffRow({ label, before, after }: { label: string; before: string; after: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-1 text-note">
      <span className="w-[68px] shrink-0 text-ink-3">{label}</span>
      <span className="text-ink-4 line-through">{before}</span>
      <span className="text-ink-4">→</span>
      <span className="min-w-0 break-all text-accent">{after}</span>
    </div>
  );
}

/** 一行只读的「仅存在于文件里」的字段。 */
export interface FileOnlyField {
  label: string;
  value: string;
}

export function SyncPanel({
  blocked,
  state,
  preview,
  busy,
  backup,
  onBackup,
  onPreview,
  onWrite,
  notice,
  failure,
  pendingCover,
  fileOnly,
}: {
  /** 为什么现在不能同步（例如「先保存到数据库」）；null = 可以。 */
  blocked: string | null;
  state: SyncState;
  preview: TagPatchResult | null;
  busy: boolean;
  backup: boolean;
  onBackup: (v: boolean) => void;
  onPreview: () => void;
  onWrite: () => void;
  notice: string | null;
  failure: string | null;
  /** 本地已经选好、但还没写进文件的封面操作。 */
  pendingCover: 'replace' | 'remove' | null;
  /** 文件里有、数据库里没有的字段（只读展示，绝不参与同步）。 */
  fileOnly: FileOnlyField[];
}) {
  const count = changeCount(preview);
  const ready = state === 'ready';

  return (
    <div className="flex min-h-0 flex-col border-b border-line-weak">
      <div className="flex shrink-0 items-baseline gap-2 px-4 pt-3 pb-1">
        <b className="text-note font-medium">同步到文件</b>
        <span className="text-cap text-ink-4">不可撤销</span>
      </div>
      <p className="shrink-0 px-4 pb-2 text-cap leading-4 text-ink-4">
        把数据库里的值写进文件标签。数据库里为空的字段<b className="font-medium text-ink-3">不会</b>去清空文件。
      </p>

      {fileOnly.length > 0 && (
        <div className="shrink-0 px-4 pb-2">
          <div className="mb-1 text-micro tracking-[.16em] text-ink-4 uppercase">仅存在于文件</div>
          <dl className="space-y-0.5 text-cap">
            {fileOnly.map((f) => (
              <div key={f.label} className="flex items-baseline gap-2">
                <dt className="w-[52px] shrink-0 text-ink-4">{f.label}</dt>
                <dd className="min-w-0 flex-1 truncate text-ink-3" title={f.value}>
                  {f.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {/* diff 区（可滚动，免得字段多时把按钮挤出可视区） */}
      <div className="min-h-0 flex-1 overflow-auto px-4 pb-2">
        {pendingCover && (
          <DiffRow
            label="封面"
            before={pendingCover === 'remove' ? '原有封面' : '原封面'}
            after={pendingCover === 'remove' ? '移除' : '换成新选的图'}
          />
        )}
        {ready && preview ? (
          <>
            {preview.diffs.map((d: TagDiff) => (
              <DiffRow key={d.key} label={FIELD_LABEL[d.key] ?? d.key} before={d.before} after={d.after} />
            ))}
            {/*
              封面单独一行的原因：引擎的 diff 只比**张数**，换一张封面是新旧都是 1 张、
              diffs 里根本没有这一行。不单独显示的话，只换封面的场景预览会是一片空白。
            */}
            {preview.cover_op && (
              <DiffRow
                label="封面"
                before={preview.cover_op === 'remove' ? '原有封面' : '原封面'}
                after={preview.cover_op === 'remove' ? '移除' : '换成数据库里那张'}
              />
            )}
          </>
        ) : (
          <p className="text-cap leading-5 text-ink-4">
            {state === 'stale'
              ? '数据库又改过了，之前的预览已过期 —— 重新点一次「预览差异」。'
              : state === 'ready' && preview && !preview.changed
                ? '数据库和文件已经一致，没有要写的字段。'
                : '点「预览差异」，先看清会写成什么。'}
          </p>
        )}
      </div>

      <div className="shrink-0 px-4 pb-3">
        {blocked && (
          <p className="mb-2 rounded-md bg-black/25 px-3 py-2 text-cap leading-4 text-ink-3">{blocked}</p>
        )}
        {failure && (
          <p className="mb-2 rounded-md bg-accent-soft px-3 py-2 text-cap leading-4 text-accent">{failure}</p>
        )}
        {notice && (
          <p className="mb-2 rounded-md bg-black/25 px-3 py-2 text-cap leading-4 text-ink-2">{notice}</p>
        )}

        <label className="mb-2 flex cursor-pointer items-center gap-2 text-cap text-ink-2">
          <input type="checkbox" checked={backup} onChange={(e) => onBackup(e.target.checked)} className="accent-accent" />
          写入前备份 .bak
        </label>

        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy || blocked !== null}
            onClick={onPreview}
            className="h-9 flex-1 rounded-full bg-surface px-3 text-note transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? '处理中…' : '预览差异'}
          </button>
          <button
            type="button"
            // 必须先预览过、且预览结果对应当前差异，才能写 —— 这是这个面板最重要的一条约束
            disabled={busy || !ready || !preview?.changed || blocked !== null}
            onClick={onWrite}
            className="h-9 flex-1 rounded-full bg-accent px-3 text-note font-medium text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {preview?.applied ? '已写入' : `写入文件${count > 0 ? ` (${count})` : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
