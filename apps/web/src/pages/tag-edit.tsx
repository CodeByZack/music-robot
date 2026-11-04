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
 * ┌─ 顶栏：编辑歌曲信息 · 文件名 · 格式 · 大小 · [✕] ───────────────┐
 * ├─ 说明（通栏一行）：改的是数据库，文件不会跟着变 ───────────────┤
 * │ 编辑区（滚动）                   │ 右栏（固定 330px）           │
 * │   左：封面 + 文件信息             │   刮削建议                   │
 * │   右：基本信息 / 编号 / 歌词       │   同步到文件（预览 → 写入）   │
 * │                                  │   [保存到数据库]（钉在底部）  │
 * └──────────────────────────────────┴─────────────────────────────┘
 * ```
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
import { ScrapeSuggestions } from './tag-edit/scrape-suggestions.tsx';
import { changeCount, SyncPanel, syncStateOf, type FileOnlyField } from './tag-edit/sync-panel.tsx';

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
  const { closing, close } = useOverlayClose('/');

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
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const patch = useMemo(
    () => (form && initial ? dbPatchOf(form, initial) : { fields: {}, invalid: [] }),
    [form, initial],
  );
  const dirty = Object.keys(patch.fields).length > 0;

  function set<K extends keyof Form>(key: K, value: string) {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
    setNotice(null);
    setFailure(null);
  }

  async function save() {
    if (!form || !initial) return;
    if (patch.invalid.length > 0) {
      setFailure(`这些字段不是有效的非负整数：${patch.invalid.join('、')}`);
      return;
    }
    if (!dirty) {
      setNotice('没有字段被改动。');
      return;
    }
    const count = Object.keys(patch.fields).length;
    setBusy(true);
    setFailure(null);
    setNotice(null);
    try {
      const res = await api.library.update(songId, patch.fields);
      setSong(res.song);
      const next = formFromSong(res.song);
      setForm(next);
      setInitial(next);
      setNotice(`已保存 ${count} 处到数据库。文件没动 —— 需要的话在右栏「同步到文件」。`);
    } catch (e) {
      setFailure(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  // ── 封面（属于文件层）────────────────────────────────────────────────
  const [newCover, setNewCover] = useState<string | null>(null);
  const [dropCover, setDropCover] = useState(false);
  // 换封面用的缓存失效序号：写盘后同一个 URL 在浏览器缓存里还是旧图（已踩），
  // 端点虽然给了 `no-store`，这里是第二道保险。
  const [coverNonce, setCoverNonce] = useState(0);

  // ── 同步到文件 ──────────────────────────────────────────────────────
  const [preview, setPreview] = useState<TagPatchResult | null>(null);
  const [previewOf, setPreviewOf] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [syncFailure, setSyncFailure] = useState<string | null>(null);
  // 备份默认**打开**：写标签不可撤销，多一个 .bak 是这里最划算的保险。
  const [backup, setBackup] = useState(true);

  // 窄屏时右栏详情区的展开状态（宽屏忽略它 —— 那边本来就常显）。
  const [sheetOpen, setSheetOpen] = useState(false);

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
    const fields = fileFieldsOf(song);
    if (noTimedLyrics) delete fields.lyrics_timed;
    return fields;
  }, [song, noTimedLyrics]);

  const coverSig = newCover ? 'new' : dropCover ? 'drop' : 'keep';
  // 预览的「有效期签名」：数据库里要写的字段 + 待写的封面 + 文件当前有没有封面。
  const syncSig = JSON.stringify(fileFields) + '|' + coverSig + '|' + (fileTags?.has_cover ? 'h' : '-');
  const syncFresh = previewOf === syncSig && preview !== null;
  const syncState = syncStateOf(syncFresh, preview);

  const syncBlocked = dirty
    ? '表单里有未保存的改动 —— 先保存到数据库，再同步到文件。'
    : !fileTags
      ? '读不到文件的标签，暂时无法同步（数据库那边照常能改）。'
      : null;

  /** 预览（`write = false`）或真的写盘（`write = true`）。 */
  async function runSync(write: boolean) {
    if (!song) return;
    setSyncBusy(true);
    setSyncFailure(null);
    setSyncNotice(null);
    try {
      const fields: TagFieldPatch = { ...fileFields };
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
      setPreviewOf(syncSig);
      if (write && result.applied) {
        setSyncNotice(
          `已写入文件：${result.file_name}，改动 ${changeCount(result)} 处${backup ? '，原文件已备份为同名 .bak' : ''}。`,
        );
        // 写成功 = 新封面已经进文件了：本地暂存清掉，回落去读服务端那张。
        setNewCover(null);
        setDropCover(false);
        setCoverNonce((n) => n + 1);
        fileQ.reload();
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
      setSheetOpen(true);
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
    setNotice('已把这条候选填进表单 —— 还没保存。确认后点「保存到数据库」。');
  }

  /** 文件里有、数据库里没有的字段（只读）。 */
  const fileOnly = useMemo<FileOnlyField[]>(() => {
    if (!fileTags) return [];
    const out: FileOnlyField[] = [];
    const composers = fileTags.composers.filter(Boolean).join('、');
    if (composers) out.push({ label: '作曲', value: composers });
    if (fileTags.comment) out.push({ label: '注释', value: fileTags.comment });
    if (fileTags.track_total != null) out.push({ label: '音轨总数', value: String(fileTags.track_total) });
    if (fileTags.disc_total != null) out.push({ label: '碟号总数', value: String(fileTags.disc_total) });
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
      <div
        className={[
          'app-bg fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 px-6',
          closing ? 'anim-overlay-out' : 'anim-overlay-in',
        ].join(' ')}
      >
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
  const saveCount = Object.keys(patch.fields).length;

  return (
    <div
      data-overlay
      className={[
        'app-bg fixed inset-0 z-50 flex flex-col overflow-hidden',
        closing ? 'anim-overlay-out' : 'anim-overlay-in',
      ].join(' ')}
    >
      {/* 顶栏。 */}
      <header className="flex h-[58px] shrink-0 items-center gap-3 border-b border-line-weak px-5">
        <h2 className="shrink-0 text-lead font-medium">编辑歌曲信息</h2>
        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-cap text-ink-4">
          {fileName}
          {format ? ` · ${format}` : ''}
          {size ? ` · ${size}` : ''}
        </span>
        <span className="flex-1" />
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

      {/* 说明：这一页改的是哪一层。必须写在最上面 —— 用户一进来就得知道
          「保存」不会动磁盘上的文件。 */}
      {/* 用**中性**配色而不是警告色：这是一句说明，不是危险提示。
          真正的危险（不可撤销）在「同步到文件」那一栏里标。 */}
      <div className="shrink-0 border-b border-line-weak bg-surface px-5 py-2 text-cap leading-4 text-ink-3">
        这里改的是<b className="font-medium text-ink">数据库</b> —— 保存后列表、详情、搜索立刻生效，
        <b className="font-medium text-ink">文件不会变</b>。要让文件跟上，用右栏的「同步到文件」。
      </div>

      {songQ.loading ? (
        <div className="p-6">
          <LoadingNote />
        </div>
      ) : songQ.error ? (
        <div className="p-6">
          <ErrorNote message={songQ.error} />
        </div>
      ) : !form || !song ? null : (
        <div className="flex min-h-0 flex-1 flex-col min-[1100px]:flex-row">
          {/* 编辑区（滚动）。只管数据库字段 —— 刮削与同步都在右栏。 */}
          <div className="min-h-0 flex-1 overflow-auto px-5 py-5">
            <div className="mx-auto flex max-w-[940px] flex-col gap-5 min-[760px]:flex-row min-[760px]:items-start">
              <aside className="w-full shrink-0 min-[760px]:w-[210px]">
                <CoverEditor
                  songId={songId}
                  hasCover={Boolean(fileTags?.has_cover) && !dropCover}
                  nonce={coverNonce}
                  picked={newCover}
                  onPick={setNewCover}
                  onRemove={() => setDropCover(true)}
                  onRefresh={() => setCoverNonce((n) => n + 1)}
                >
                  <dl className="space-y-1.5 text-cap">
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

              <div className="min-w-0 flex-1 space-y-4">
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
                  {/* 音轨 / 碟号 并排：各自很窄，竖着排太浪费 */}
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
                        <span className="text-nav text-ink-2">歌词</span>
                        <span className="text-cap text-ink-4">{form.lyrics.length} 字 · 播放页读这份</span>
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
                        <span className="text-nav text-ink-2">同步歌词</span>
                        <span className="text-cap text-ink-4">每行形如 [00:12.34]歌词</span>
                      </div>
                      <textarea
                        className={`${INPUT} h-[180px] w-full resize-y py-2.5 font-mono text-note leading-5`}
                        value={form.timed_lyrics}
                        onChange={(e) => set('timed_lyrics', e.target.value)}
                        placeholder="（数据库里没有带时间轴的歌词）"
                      />
                      {noTimedLyrics && (
                        <p className="mt-1.5 text-cap leading-4 text-ink-4">
                          FLAC 文件没有存放同步歌词的位置 —— 同步到文件时会跳过它（数据库里这份照留，播放页仍然能用）。
                        </p>
                      )}
                    </div>
                  </div>
                </Section>
              </div>
            </div>
          </div>

          {/* 右栏：刮削（找值）→ 同步到文件（落盘）→ 保存到数据库（钉底）。
              宽屏常显；窄屏详情默认折叠、只留底部动作栏 —— 空间金贵。 */}
          <aside className="flex shrink-0 flex-col border-line-weak bg-black/15 max-[1099px]:border-t min-[1100px]:w-[330px] min-[1100px]:border-l">
            <div
              className={[
                'flex min-h-0 flex-col min-[1100px]:flex-1',
                'max-[1099px]:max-h-[46vh] max-[1099px]:overflow-auto',
                sheetOpen ? '' : 'max-[1099px]:hidden',
              ].join(' ')}
            >
              <div
                className={[
                  'flex shrink-0 flex-col border-b border-line-weak',
                  scrapeOpen ? 'min-h-0 max-[1099px]:max-h-[30vh] min-[1100px]:max-h-[40%]' : '',
                ].join(' ')}
              >
                <ScrapeSuggestions
                  open={scrapeOpen}
                  data={scrape}
                  busy={scrapeBusy}
                  error={scrapeError}
                  currentOf={currentOf}
                  onApply={applyProposal}
                  onUseCover={(d) => {
                    setNewCover(d);
                    setDropCover(false);
                    setNotice('已把刮削到的封面放进封面栏 —— 还没写盘，随「同步到文件」一起写。');
                  }}
                  onResearch={openScrape}
                  onToggleOpen={() => setScrapeOpen((v) => !v)}
                />
              </div>

              <div className="flex min-h-0 flex-1 flex-col">
                <SyncPanel
                  blocked={syncBlocked}
                  state={syncState}
                  preview={preview}
                  busy={syncBusy}
                  backup={backup}
                  onBackup={setBackup}
                  onPreview={() => void runSync(false)}
                  onWrite={() => void runSync(true)}
                  notice={syncNotice}
                  failure={syncFailure}
                  pendingCover={newCover ? 'replace' : dropCover ? 'remove' : null}
                  fileOnly={fileOnly}
                />
              </div>
            </div>

            {/* 底部动作栏：这一页的主出口（保存到数据库），必须常显。 */}
            <div className="shrink-0 border-t border-line-weak px-4 py-3">
              {failure && (
                <p className="mb-2 rounded-md bg-accent-soft px-3 py-2 text-cap leading-4 text-accent">{failure}</p>
              )}
              {notice && (
                <p className="mb-2 rounded-md bg-black/25 px-3 py-2 text-cap leading-4 text-ink-2">{notice}</p>
              )}

              {/* 这一行**只在窄屏渲染**：宽屏详情常显，没有可折叠的东西。 */}
              <button
                type="button"
                onClick={() => setSheetOpen((v) => !v)}
                aria-expanded={sheetOpen}
                className="mb-2 flex w-full items-center gap-2 rounded-md bg-black/20 px-2.5 py-1.5 text-left text-cap text-ink-3 transition-colors hover:bg-black/30 min-[1100px]:hidden"
              >
                <span className={dirty ? 'text-ink-2' : ''}>{dirty ? `${saveCount} 处待保存` : '与数据库一致'}</span>
                <span className="flex-1" />
                <span>{sheetOpen ? '收起详情' : '刮削 / 同步'}</span>
                <svg
                  className={`ico-xs transition-transform ${sheetOpen ? 'rotate-180' : ''}`}
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.8}
                  strokeLinecap="round"
                >
                  <path d="M3.5 6 8 10.5 12.5 6" />
                </svg>
              </button>

              {patch.invalid.length > 0 && (
                <p className="mb-2 text-cap leading-4 text-accent">{patch.invalid.join('、')} 需要非负整数</p>
              )}

              <button
                type="button"
                disabled={busy || !dirty || patch.invalid.length > 0}
                onClick={() => void save()}
                className="h-9 w-full rounded-full bg-accent px-3 text-note font-medium text-white transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy ? '保存中…' : dirty ? `保存到数据库 (${saveCount})` : '保存到数据库'}
              </button>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
