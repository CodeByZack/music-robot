/**
 * 歌曲信息编辑页 —— **全屏浮层**，与设置页 / 播放页同一种形态。
 *
 * ## 这一页改的是哪一层
 *
 * **数据库**。`songs` 表是应用层的真相：列表、详情、搜索、播放读的都是它。
 * 所以「保存」一按就生效、可撤回、不碰磁盘。
 *
 * 文件是**另一层**（APIC / TIT2 / USLT …）。要让文件跟着变，得走右栏的
 * 「同步到文件」—— 那是个**显式、不可撤销**的动作（`atomic_replace` 没有备份）。
 * 这两件事以前共用一个表单和一个按钮，于是「列表变了、文件没变」看着像 bug。
 *
 * ```
 * ┌─ 顶栏：编辑歌曲信息 · 文件名 · 格式 · 大小 · [刮削建议][同步到文件][✕] ┐
 * │ 编辑区（滚动）                                                          │
 * │   左 248：封面 + 文件信息（只读）     右 flex-1：基本信息 / 编号 / 歌词    │
 * ├─ 底部动作条：N 处待保存 ············ [撤销改动] [保存] ─────────────────┤
 * └─────────────────────────────────────────────────────────────────────────┘
 * ```
 *
 * 2026-11-06 重排（用户：「抛开目前这个布局，重新设计 —— 重点是歌曲信息编辑；
 * 写到文件只作为一个功能入口，点完弹一个弹窗，显示预览改动，确认了再写入」）：
 * 原来右侧那条常驻的「刮削 / 同步」栏整个撤掉，**表单占满宽度**；
 * 写文件降级成顶栏一颗按钮 → `tag-edit/sync-dialog.tsx` 里看差异再确认。
 * 页面进出场动画也一并去掉。
 *
 * ## 为什么保存没有「预览」这一步
 *
 * 预览的意义是「写之前知道自己要毁掉什么」。改数据库不毁东西：旧值随时能改回去，
 * 也不会碰磁盘上的文件。给一个日常动作加两道闸只会让「同步到文件」那道真正的闸
 * 显得不严肃。而文件那一侧**保留**了完整的「预览差异 → 写入」流程。
 *
 * ## 字段只有数据库真有的那些
 *
 * 作曲 / 注释 / 音轨总数 / 碟号总数在 `songs` 表里**没有列**，它们只存在于文件里。
 * 这一页不假装能改它们，而是在「同步到文件」里**只读**列出来（`fileOnly`）——
 * 否则「同步」就是盲写。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import type { ScrapeProposal, ScrapeQueryResult, Song, TagFieldPatch, TagPatchResult } from '@music-robot/core';
import { clearedFields } from '@music-robot/core';
import { api } from '@/lib/client.ts';
import { useSession } from '@/lib/session.tsx';
import { useOverlayClose } from '@/lib/use-overlay-close.ts';
import { ErrorNote, LoadingNote, useAsync } from '@/lib/use-async.tsx';
import { CoverEditor } from './tag-edit/cover-editor.tsx';
import {
  dbPatchOf,
  fileFieldsOf,
  formFromSong,
  INPUT,
  ListInput,
  Meta,
  propText,
  Row,
  SCRAPE_FIELDS,
  Section,
  type Form,
} from './tag-edit/parts.tsx';
import { Dialog } from '@/components/dialog.tsx';
import { useToast } from '@/components/toast.tsx';
import { ScrapeSuggestions } from './tag-edit/scrape-suggestions.tsx';
import { changeCount, SyncDialog, syncStateOf, type FileOnlyField } from './tag-edit/sync-dialog.tsx';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 缓存里那张封面（`/api/songs/{id}/cover`）→ base64 data URL。
 *
 * 为什么要它：自动刮削默认**只入库**，封面落在 `covers/{id}.img`，文件里没有。
 * 「把数据库里的东西写进文件」如果不能带上这张图，那最常见的那次同步就白做了。
 * 取不到就返回 undefined —— 少写一张封面，不该让整次同步失败。
 */
async function readCachedCover(songId: number): Promise<{ data: string } | undefined> {
  try {
    const res = await fetch(`/api/songs/${songId}/cover`);
    if (!res.ok) return undefined;
    const blob = await res.blob();
    if (!blob.type.startsWith('image/')) return undefined;
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error('读取缓存封面失败'));
      r.readAsDataURL(blob);
    });
    return { data };
  } catch {
    return undefined;
  }
}

export default function SongEditPage() {
  const { id: rawId } = useParams<{ id: string }>();
  const songId = Number(rawId);
  // 2026-11-06：去掉进出场动画（用户要求「编辑歌曲信息的过渡动画也先删掉」），
  // 连退场那 180ms 的等待一起去掉。
  const { close } = useOverlayClose('/', 0);

  const loadSong = useCallback(() => api.library.song(songId), [songId]);
  const songQ = useAsync(loadSong, [songId]);
  // 文件标签只用于**对照**（封面状态 / FLAC 判断 / 仅文件字段），不参与编辑。
  const loadFile = useCallback(() => api.tags.get(songId), [songId]);
  const fileQ = useAsync(loadFile, [songId]);

  // 保存的响应就是更新后的整首歌，直接用它，省一次往返。
  const [song, setSong] = useState<Song | null>(null);
  useEffect(() => {
    if (songQ.data) setSong(songQ.data.song);
  }, [songQ.data]);

  const [form, setForm] = useState<Form | null>(null);
  const [initial, setInitial] = useState<Form | null>(null);
  // 只在首次填充，免得用户编辑到一半被覆盖。
  useEffect(() => {
    if (!song || initial !== null) return;
    const next = formFromSong(song);
    setForm(next);
    setInitial(next);
  }, [song, initial]);

  // ── 保存到数据库 ────────────────────────────────────────────────────
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const toast = useToast();

  const patch = useMemo(
    () => (form && initial ? dbPatchOf(form, initial) : { fields: {}, invalid: [] }),
    [form, initial],
  );
  // 封面（2026-11-06 起是普通字段，存进 song_covers 表）
  const [newCover, setNewCover] = useState<string | null>(null);
  const [dropCover, setDropCover] = useState(false);
  // 换封面用的缓存失效序号：写盘 / 写库后同一个 URL 在浏览器缓存里还是旧图（已踩），
  // 端点虽然给了 no-store，这里是第二道保险。
  const [coverNonce, setCoverNonce] = useState(0);
  /** 已经存进数据库的那张（显示用；`newCover` 是还没保存的那张）。 */
  const [savedCover, setSavedCover] = useState<string | null>(null);
  const coverDirty = newCover !== null || dropCover;

  // 「有改动」＝ 文本/数字字段变了，**或者**封面换了
  const dirty = Object.keys(patch.fields).length > 0 || coverDirty;

  function set<K extends keyof Form>(key: K, value: string) {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
    setFailure(null);
  }

  /** 放弃所有没保存的改动（字段和封面一起）。 */
  function reset() {
    if (initial) setForm(initial);
    setNewCover(null);
    setDropCover(false);
    setFailure(null);
  }

  async function save() {
    if (!form || !initial) return;
    if (patch.invalid.length > 0) {
      setFailure(`这些字段不是有效的非负整数：${patch.invalid.join('、')}`);
      return;
    }
    if (!dirty) return;
    const count = Object.keys(patch.fields).length + (coverDirty ? 1 : 0);
    setBusy(true);
    setFailure(null);
    try {
      // 封面和文本字段走**同一个** PATCH（2026-11-06）：后端把它写进 song_covers，
      // 不碰文件，也不动同专辑其它歌的封面。所以「保存」现在真的能保存封面。
      const body = {
        ...patch.fields,
        ...(newCover ? { cover: { data: newCover } } : dropCover ? { cover: null } : {}),
      };
      const res = await api.library.update(songId, body);
      setSong(res.song);
      const next = formFromSong(res.song);
      setForm(next);
      setInitial(next);
      // 数据库里的封面换了 → 界面上的图要重新取（缓存按 URL 来，不换 nonce 还是旧图）。
      if (coverDirty) {
        setCoverNonce((n) => n + 1);
        // 保存后封面区要显示**刚存进去的那张**：文件里那张还是旧的，
        // 而封面区默认读的是文件内嵌封面（`/tags/cover`）。
        setSavedCover(dropCover ? null : newCover);
        setNewCover(null);
        setDropCover(false);
        fileQ.reload();
      }
      toast(`已保存 ${count} 处到数据库`);
    } catch (e) {
      setFailure(messageOf(e));
    } finally {
      setBusy(false);
    }
  }


  // ── 同步到文件 ──────────────────────────────────────────────────────
  const [syncOpen, setSyncOpen] = useState(false);
  /** 勾了「清空」的文件独有字段（作曲/注释/音轨总数/碟号总数）。 */
  const [fileOnlyClears, setFileOnlyClears] = useState<string[]>([]);
  const [preview, setPreview] = useState<TagPatchResult | null>(null);
  const [previewOf, setPreviewOf] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncFailure, setSyncFailure] = useState<string | null>(null);
  // 备份默认**打开**：写标签不可撤销，多一个 .bak 是这里最划算的保险。
  const [backup, setBackup] = useState(true);


  // ── 刮削（只查不写）────────────────────────────────────────────────
  //
  // 刮削**不写任何东西**：结果填进表单 → 用户决定改不改 → 保存到数据库
  // → 想落盘再同步到文件。以前它面对着「直接覆盖原文件」的按钮，风险太大。
  const [scrapeOpen, setScrapeOpen] = useState(false);
  const [scrape, setScrape] = useState<ScrapeQueryResult | null>(null);
  const [scrapeBusy, setScrapeBusy] = useState(false);
  const [scrapeError, setScrapeError] = useState<string | null>(null);
  // 会发起外部网络请求，后端仅限管理员（与 /api/scrape 同档）。
  const { user } = useSession();
  const isAdmin = user?.role === 'admin';

  const fileTags = fileQ.data?.tags ?? null;
  // FLAC 没有同步歌词的键 —— 同步时跳过它（数据库里那份照留，播放页还能用）。
  const format = fileQ.data?.file.format ?? song?.format ?? '';
  const noTimedLyrics = format === 'flac';

  const fileFields = useMemo(() => {
    if (!song) return {};
    // 数据库里的值 + 「数据库空、文件有」的字段显式清空（否则删掉的流派写不回文件）
    const fields = { ...fileFieldsOf(song), ...(fileTags ? clearedFields(song, fileTags) : {}) };
    if (noTimedLyrics) delete fields.lyrics_timed;
    return fields;
  }, [song, fileTags, noTimedLyrics]);

  const coverSig = newCover ? 'new' : dropCover ? 'drop' : 'keep';
  // 预览的「有效期签名」：数据库里要写的字段 + 待写的封面 + 文件当前有没有封面。
  const syncSigOf = (clears: string[]) =>
    JSON.stringify(fileFields) + '|' + coverSig + '|' + (fileTags?.has_cover ? 'h' : '-') + '|' + clears.join(',');
  const syncSig = syncSigOf(fileOnlyClears);
  const syncFresh = previewOf === syncSig && preview !== null;
  const syncState = syncStateOf(syncFresh, preview);

  const syncBlocked = dirty
    ? '表单里有未保存的改动 —— 先保存到数据库，再同步到文件。'
    : !fileTags
      ? '读不到文件的标签，暂时无法同步（数据库那边照常能改）。'
      : null;

  /** 预览（`write = false`）或真的写盘（`write = true`）。 */
  async function runSync(write: boolean, clears: string[] = fileOnlyClears) {
    if (!song) return;
    setSyncBusy(true);
    setSyncFailure(null);
    setSyncNotice(null);
    try {
      const fields: TagFieldPatch = { ...fileFields };
      // 「仅存在于文件」里勾了清空的字段：显式传 null
      for (const key of clears) (fields as Record<string, null>)[key] = null;
      if (newCover) {
        fields.cover = { data: newCover };
      } else if (dropCover) {
        fields.cover = null;
      } else if (fileTags && !fileTags.has_cover) {
        // 文件里没有、缓存里有 → 一起写进去。只入库的刮削就是这种状态，
        // 不补这一步的话「同步到文件」永远补不上封面。
        const cached = await readCachedCover(songId);
        if (cached) fields.cover = cached;
      }
      const result = await api.tags.patch(songId, {
        fields,
        dry_run: !write,
        ...(write ? { backup } : {}),
      });
      setPreview(result);
      setPreviewOf(syncSigOf(clears));
      if (write && result.applied) {
        setSyncNotice(
          `已写入文件：${result.file_name}，改动 ${changeCount(result)} 处${backup ? '；校验通过，临时备份已删除' : ''}。`,
        );
        // 写成功 = 新封面已经进文件了：本地暂存清掉，回落去读服务端那张。
        setNewCover(null);
        setDropCover(false);
        setSavedCover(null);
        setCoverNonce((n) => n + 1);
        fileQ.reload();
        // 写完之后**重新算一遍差异**：这一轮已经写完，正确状态是「没有要写的字段」。
        // 不重算的话弹窗会一直停在那份「即将写入」的差异上（按钮还写着「已写入」），
        // 看着像没生效 —— 用户 2026-11-06 报的就是这个。
        const after = await api.tags.patch(songId, { fields: {}, dry_run: true });
        setPreview(after);
        setPreviewOf(syncSig);
      } else if (!result.changed) {
        setSyncNotice('文件和数据库已经一致，没有要写的字段。');
      }
    } catch (e) {
      setSyncFailure(messageOf(e));
    } finally {
      setSyncBusy(false);
    }
  }

  /** 只查不写地问插件。结果交给刮削面板展示。 */
  async function runScrape() {
    setScrapeBusy(true);
    setScrapeError(null);
    try {
      setScrape(await api.tags.queryScrape(songId));
    } catch (e) {
      setScrapeError(messageOf(e));
    } finally {
      setScrapeBusy(false);
    }
  }

  function openScrape() {
    setScrapeOpen(true);
    setScrape(null);
    void runScrape();
  }

  /** 表单里对应字段的当前值（对比展示用）。 */
  const currentOf = (formKey: (typeof SCRAPE_FIELDS)[number]['formKey']) => (form ? form[formKey] : '');

  /**
   * 把提议填进表单（**一个字节都不写**）。
   *
   * 只填插件**确实给出**的字段：`key in tags` 而不是看值真假 —— 缺失与空串的语义都是
   * 「不修改」，按真假判断就会把「没提这个字段」误当成「要清空」。
   */
  function applyProposal(p: ScrapeProposal) {
    const t = p.tags;
    setForm((prev) => {
      if (!prev) return prev;
      const next = { ...prev };
      for (const { key, formKey } of SCRAPE_FIELDS) {
        if (key in t) next[formKey] = propText(t[key as keyof typeof t]);
      }
      if (p.lyrics) next.lyrics = p.lyrics;
      return next;
    });
    toast('已把这条候选填进表单（还没保存）');
  }

  /** 文件里有、数据库里没有的字段（只读）。 */
  const fileOnly = useMemo<FileOnlyField[]>(() => {
    if (!fileTags) return [];
    const out: FileOnlyField[] = [];
    const composers = fileTags.composers.filter(Boolean).join('、');
    if (composers) out.push({ key: 'composers', label: '作曲', value: composers });
    if (fileTags.comment) out.push({ key: 'comment', label: '注释', value: fileTags.comment });
    if (fileTags.track_total != null)
      out.push({ key: 'track_total', label: '音轨总数', value: String(fileTags.track_total) });
    if (fileTags.disc_total != null)
      out.push({ key: 'disc_total', label: '碟号总数', value: String(fileTags.disc_total) });
    return out;
  }, [fileTags]);

  /**
   * 非管理员：**整页拦住**，而不是只藏某几个按钮。
   *
   * 这一页的两个写接口都挂 `AdminUser`（改库、写文件都是管理动作），
   * 只藏按钮的话用户能改一屏字段、点下去才收到 403 —— 那比不给入口差得多。
   */
  if (!isAdmin) {
    return (
      <div className="bg-canvas fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 px-6">
        <p className="text-lead font-medium">编辑歌曲信息仅管理员可用</p>
        <p className="max-w-[380px] text-center text-nav text-ink-3">
          改库和写文件都会影响所有人的曲库，所以只开放给管理员。
          你可以继续使用曲库、播放、歌单与点歌。
        </p>
        <button
          type="button"
          onClick={close}
          className="h-9 rounded-full bg-surface px-4 text-nav transition-colors hover:bg-surface-hover"
        >
          返回
        </button>
      </div>
    );
  }

  const fileName = fileQ.data?.file.name ?? '';
  const size = song?.file_size ? `${(song.file_size / 1024 / 1024).toFixed(1)} MB` : '';
  const saveCount = Object.keys(patch.fields).length + (coverDirty ? 1 : 0);

  return (
    // 2026-11-06 重排：**编辑就是主角**。右栏那条常驻的「刮削 / 同步」抽走了，
    // 「写文件」降级成顶栏的一颗按钮 → 弹窗里看差异 → 确认才写。
    <div data-overlay className="bg-canvas fixed inset-0 z-50 flex flex-col overflow-hidden">
      {/* 顶栏：标题 + 文件信息 + 两个动作 + 关闭 */}
      <header className="flex h-[60px] shrink-0 items-center gap-3 border-b border-line-weak px-6">
        <h2 className="shrink-0 text-section font-medium">编辑歌曲信息</h2>
        <span className="min-w-0 truncate text-note text-ink-4">
          {fileName}
          {format ? ` · ${format}` : ''}
          {size ? ` · ${size}` : ''}
        </span>
        <span className="flex-1" />
        {isAdmin && (
          <button
            type="button"
            onClick={openScrape}
            disabled={scrapeBusy}
            className="h-9 shrink-0 rounded-md border border-line px-3.5 text-note text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-40"
          >
            {scrapeBusy ? '查询中…' : '刮削建议'}
          </button>
        )}
        <button
          type="button"
          onClick={() => setSyncOpen(true)}
          className="h-9 shrink-0 rounded-md border border-line px-3.5 text-note text-ink-2 transition-colors hover:bg-surface-hover hover:text-ink"
        >
          同步到文件
        </button>
        <button
          type="button"
          onClick={close}
          title="关闭"
          aria-label="关闭歌曲信息编辑"
          className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
        >
          <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </header>

      {songQ.loading ? (
        <div className="p-6">
          <LoadingNote />
        </div>
      ) : songQ.error ? (
        <div className="p-6">
          <ErrorNote message={songQ.error} />
        </div>
      ) : !form || !song ? null : (
        <>
          <div className="min-h-0 flex-1 overflow-auto px-6 py-6">
            <div className="mx-auto flex max-w-[1060px] flex-col gap-8 min-[880px]:flex-row min-[880px]:items-start">
              {/* 左：封面 + 文件信息（只读）。窄屏落在表单上面。 */}
              <aside className="w-full shrink-0 min-[880px]:w-[248px]">
                <CoverEditor
                  songId={songId}
                  hasCover={Boolean(fileTags?.has_cover) && !dropCover}
                  nonce={coverNonce}
                  picked={newCover ?? savedCover}
                  onPick={(data) => {
                    setNewCover(data);
                    setSavedCover(null);
                  }}
                  onRemove={() => {
                    setDropCover(true);
                    setSavedCover(null);
                  }}
                  onRefresh={() => setCoverNonce((n) => n + 1)}
                >
                  <dl className="space-y-1.5 text-cap">
                    <Meta label="格式" value={format || '—'} />
                    <Meta label="大小" value={size || '—'} />
                    <Meta
                      label="封面"
                      value={
                        newCover
                          ? '待替换'
                          : dropCover
                            ? '待移除'
                            : fileTags?.has_cover
                              ? fileTags.cover_mime ?? '有'
                              : fileTags
                                ? '无'
                                : '—'
                      }
                    />
                    <Meta label="歌词" value={fileTags?.lyrics ? '有' : '无'} />
                    <Meta
                      label="同步歌词"
                      value={noTimedLyrics ? '不支持' : fileTags?.lyrics_timed ? '有' : '无'}
                    />
                  </dl>
                </CoverEditor>
              </aside>

              {/* 右：表单本体。字段分组不变，只是从「卡片套卡片」改成素面表单。 */}
              <div className="min-w-0 flex-1 space-y-7">
                <Section title="基本信息">
                  <Row label="标题">
                    <input className={`${INPUT} w-full`} value={form.title} onChange={(e) => set('title', e.target.value)} />
                  </Row>
                  <Row label="歌手" hint="多个用「 / 」分隔">
                    <ListInput value={form.artists} onChange={(v) => set('artists', v)} />
                  </Row>
                  <Row label="专辑">
                    <input className={`${INPUT} w-full`} value={form.album} onChange={(e) => set('album', e.target.value)} />
                  </Row>
                  <Row label="专辑艺术家" hint="留空则按第一个歌手算">
                    <input
                      className={`${INPUT} w-full`}
                      value={form.album_artist}
                      onChange={(e) => set('album_artist', e.target.value)}
                    />
                  </Row>
                  <Row label="年份">
                    <input className={`${INPUT} w-full`} value={form.year} onChange={(e) => set('year', e.target.value)} />
                  </Row>
                </Section>

                <Section title="编号与分类">
                  <div className="grid gap-x-6 min-[701px]:grid-cols-2">
                    <Row label="音轨">
                      <input
                        className={`${INPUT} w-[92px] text-center`}
                        inputMode="numeric"
                        value={form.track}
                        onChange={(e) => set('track', e.target.value)}
                      />
                    </Row>
                    <Row label="碟号">
                      <input
                        className={`${INPUT} w-[92px] text-center`}
                        inputMode="numeric"
                        value={form.disc}
                        onChange={(e) => set('disc', e.target.value)}
                      />
                    </Row>
                  </div>
                  <Row label="流派" hint="多个用「 / 」分隔">
                    <ListInput value={form.genres} onChange={(v) => set('genres', v)} />
                  </Row>
                </Section>

                <Section title="歌词">
                  <div className="space-y-4">
                    <div>
                      <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2">
                        <span className="text-lead text-ink-2">歌词</span>
                        <span className="text-note text-ink-4">{form.lyrics.length} 字 · 播放页读这份</span>
                      </div>
                      <textarea
                        className={`${INPUT} h-[180px] w-full resize-y py-2.5 font-mono text-note leading-5`}
                        value={form.lyrics}
                        onChange={(e) => set('lyrics', e.target.value)}
                        placeholder="（数据库里没有歌词）"
                      />
                    </div>
                    <div>
                      <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2">
                        <span className="text-lead text-ink-2">同步歌词</span>
                        <span className="text-note text-ink-4">每行形如 [00:12.34]歌词</span>
                      </div>
                      <textarea
                        className={`${INPUT} h-[180px] w-full resize-y py-2.5 font-mono text-note leading-5`}
                        value={form.timed_lyrics}
                        onChange={(e) => set('timed_lyrics', e.target.value)}
                        placeholder="（数据库里没有带时间轴的歌词）"
                      />
                      {noTimedLyrics && (
                        <p className="mt-1.5 text-cap leading-4 text-ink-4">
                          FLAC 没有存放同步歌词的位置 —— 同步到文件时跳过它（数据库里这份照留，播放页仍然能用）。
                        </p>
                      )}
                    </div>
                  </div>
                </Section>
              </div>
            </div>
          </div>

          {/* 底部动作条：这一页唯一的常驻操作区。左边是「现在是什么状态」，
              右边是「放弃 / 保存」。 */}
          <footer className="flex shrink-0 flex-wrap items-center gap-3 border-t border-line-weak bg-canvas px-6 py-3">
            {/* 封面 2026-11-06 起是**普通字段**（存进 song_covers 表），
                所以这里只有两种状态：有改动 / 与数据库一致。 */}
            <span className="text-cap text-ink-4">
              {dirty ? `${saveCount} 处待保存` : '与数据库一致'}
            </span>
            {patch.invalid.length > 0 && (
              <span className="text-cap text-accent">{patch.invalid.join('、')} 需要非负整数</span>
            )}
            {failure && <span className="text-cap text-accent">{failure}</span>}
            <span className="flex-1" />
            <button
              type="button"
              onClick={reset}
              disabled={(!dirty && !coverDirty) || busy}
              className="h-9 rounded-full px-4 text-note text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              撤销改动
            </button>
            <button
              type="button"
              disabled={busy || !dirty || patch.invalid.length > 0}
              onClick={() => void save()}
              className="h-9 rounded-full bg-accent-strong px-5 text-note font-medium text-canvas transition-colors hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy ? '保存中…' : dirty ? `保存 (${saveCount})` : '保存'}
            </button>
          </footer>
        </>
      )}

      {syncOpen && (
        <SyncDialog
          blocked={syncBlocked}
          state={syncState}
          preview={preview}
          busy={syncBusy}
          backup={backup}
          onBackup={setBackup}
          onPreview={() => void runSync(false)}
          onWrite={() => void runSync(true)}
          onClose={() => setSyncOpen(false)}
          notice={syncNotice}
          failure={syncFailure}
          fileOnly={fileOnly}
          clears={fileOnlyClears}
          onToggleClear={(key) => {
            const next = fileOnlyClears.includes(key)
              ? fileOnlyClears.filter((k) => k !== key)
              : [...fileOnlyClears, key];
            setFileOnlyClears(next);
            // 重新预览：差异要立刻反映「这一项也要清」
            void runSync(false, next);
          }}
        />
      )}

      {scrapeOpen && (
        <Dialog title="刮削建议" onClose={() => setScrapeOpen(false)} width={560}>
          <div>
            <ScrapeSuggestions
              open
              data={scrape}
              busy={scrapeBusy}
              error={scrapeError}
              currentOf={currentOf}
              onApply={(p) => {
                applyProposal(p);
                setScrapeOpen(false);
              }}
              onUseCover={(d) => {
                setNewCover(d);
                setDropCover(false);
                toast('已把封面放进封面栏（随「同步到文件」一起写）');
                setScrapeOpen(false);
              }}
              onResearch={openScrape}
              onToggleOpen={() => setScrapeOpen(false)}
            />
          </div>
        </Dialog>
      )}
    </div>
  );
}
