import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { CandidateTags } from '@music-robot/core';
import { Panel } from '@/components/panel.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { ErrorNote, LoadingNote, useAsync } from '@/lib/use-async.tsx';
import { useOverlayClose } from '@/lib/use-overlay-close.ts';

/**
 * 入库前的**确认页**（/candidates/:id）。
 *
 * 请求列表里的确认卡只能听 + 看几个数字；这一页摊开的是**文件里真实的标签**
 * （标题/歌手/专辑/年份/流派/音轨/封面/有没有歌词）和原始链接 —— 下错版本时，
 * 这里是最后一道闸门。
 *
 * 边界：改字段 = 写 staging 文件自己的标签；点「入库」才 move + 扫描 + 写库。
 */
export default function CandidateReviewPage() {
  const { id: rawId } = useParams();
  const id = Number(rawId);
  const navigate = useNavigate();
  const toast = useToast();
  const { close } = useOverlayClose('/settings/requests', 0);

  const load = useCallback(() => api.candidates.detail(id), [id]);
  const query = useAsync(load, [id]);

  const [form, setForm] = useState<TagsForm | null>(null);
  const [initial, setInitial] = useState<TagsForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [coverBroken, setCoverBroken] = useState(false);

  useEffect(() => {
    if (!query.data) return;
    const next = formOf(query.data.tags);
    setForm(next);
    setInitial(next);
    setCoverBroken(false);
  }, [query.data]);

  const dirty = useMemo(() => {
    if (!form || !initial) return false;
    return (Object.keys(form) as (keyof TagsForm)[]).some((k) => form[k] !== initial[k]);
  }, [form, initial]);

  function set<K extends keyof TagsForm>(key: K, value: string) {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  async function save() {
    if (!form || !dirty) return;
    setBusy(true);
    try {
      await api.candidates.updateTags(id, {
        title: form.title,
        artist: form.artist,
        album: form.album,
        album_artist: form.album_artist,
        year: form.year,
        genre: form.genre,
        track: form.track.trim() === '' ? undefined : Number(form.track),
        disc: form.disc.trim() === '' ? undefined : Number(form.disc),
      });
      toast('已写进候选文件');
      query.reload();
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    setBusy(true);
    try {
      const res = await api.candidates.approve(id);
      toast(res.song_id ? '已入库（歌曲 #' + res.song_id + '）' : '已入库');
      navigate('/settings/requests', { replace: true });
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    setBusy(true);
    try {
      await api.candidates.reject(id);
      toast('已丢弃这条候选');
      close();
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  const candidate = query.data?.candidate;
  const tags = query.data?.tags;

  return (
    <div data-overlay className="bg-canvas fixed inset-0 z-50 overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-[1000px] flex-col px-8 py-6">
        <header className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h1 className="text-title text-ink">入库前确认</h1>
            <p className="mt-1 text-lead text-ink-3">
              下面这些就是文件里真实的内容 —— 觉得对了再入库。改字段只写这个候选文件，不碰曲库。
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="关闭"
            className="rounded-md p-2 text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
          >
            ✕
          </button>
        </header>

        {query.loading && <LoadingNote />}
        {query.error && <ErrorNote message={query.error} />}

        {/* 文件已经不在（被新的一次获取取代 / 被清理）：页面上必须说清楚，
            而不是留一整片空白 —— 实测就是这样，人看到一个空页面完全不知道发生了什么。 */}
        {candidate && !tags && (
          <div className="flex flex-col items-start gap-3 rounded-lg border border-line-weak bg-black/25 p-4">
            <p className="text-lead text-ink-2">这条候选的文件已经不在了。</p>
            <p className="text-cap text-ink-4">
              通常是又搜了一次（新候选会顶替旧的），或者临时文件被清理过。回到列表重新搜一次即可。
            </p>
            <button
              type="button"
              onClick={() => navigate('/settings/requests')}
              className="h-9 rounded-full bg-accent px-4 text-nav font-medium text-white transition-colors hover:brightness-110"
            >
              回列表重新搜索
            </button>
          </div>
        )}

        {candidate && tags && form && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-[228px_minmax(0,1fr)] items-start gap-6">
              <div className="flex flex-col gap-3">
                <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded-lg bg-surface-hover">
                  {coverBroken || tags.cover_count === 0 ? (
                    <span className="text-cap text-ink-4">没有封面</span>
                  ) : (
                    <img
                      src={api.candidates.coverUrl(candidate.id)}
                      alt="候选封面"
                      className="h-full w-full object-cover"
                      onError={() => setCoverBroken(true)}
                    />
                  )}
                </div>
                <div className="text-cap text-ink-4">
                  {candidate.provider}
                  {candidate.format ? ' · ' + candidate.format : ''}
                  {tags.bitrate_bps ? ' · ' + Math.round(tags.bitrate_bps / 1000) + ' kbps' : ''}
                  {tags.sample_rate ? ' · ' + (tags.sample_rate / 1000).toFixed(1) + ' kHz' : ''}
                  {candidate.duration_ms ? ' · ' + mmss(candidate.duration_ms) : ''}
                </div>
                {tags.has_lyrics || tags.has_lyrics_timed ? (
                  <div className="text-cap text-ink-3">已写入歌词</div>
                ) : null}
                {candidate.source_url && (
                  <div className="min-w-0 text-cap">
                    <span className="mr-1.5 text-ink-4">原始链接</span>
                    <a
                      href={candidate.source_url}
                      target="_blank"
                      rel="noreferrer"
                      className="break-all text-accent underline decoration-dotted underline-offset-2 hover:brightness-110"
                    >
                      {candidate.source_url}
                    </a>
                  </div>
                )}
              </div>

              <Panel title="歌曲信息">
                <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-x-3 gap-y-2 pb-1">
                  <Field label="标题" value={form.title} onChange={(v) => set('title', v)} />
                  <Field label="歌手" value={form.artist} onChange={(v) => set('artist', v)} />
                  <Field label="专辑" value={form.album} onChange={(v) => set('album', v)} />
                  <Field label="专辑歌手" value={form.album_artist} onChange={(v) => set('album_artist', v)} />
                  <Field label="年份" value={form.year} onChange={(v) => set('year', v)} />
                  <Field label="流派" value={form.genre} onChange={(v) => set('genre', v)} />
                  <Field label="音轨" value={form.track} onChange={(v) => set('track', v)} />
                  <Field label="碟号" value={form.disc} onChange={(v) => set('disc', v)} />
                </div>
                <p className="mt-2 text-cap text-ink-4">多个歌手 / 流派用「 / 」分隔</p>
              </Panel>
            </div>

            {/* 歌词：确认页必须能读到原文 —— 只显示「已写入歌词」等于没给信息 */}
            <Panel
              title="歌词"
              hint={
                tags.lyrics_timed
                  ? '带时间轴（入库后播放页可滚动）'
                  : tags.lyrics
                    ? '纯文本'
                    : undefined
              }
            >
              {tags.lyrics_timed || tags.lyrics ? (
                <pre className="max-h-[260px] overflow-y-auto whitespace-pre-wrap break-words font-[inherit] text-lead leading-relaxed text-ink-2">
                  {tags.lyrics_timed ?? tags.lyrics}
                </pre>
              ) : (
                <p className="text-lead text-ink-4">这首歌没有抓到歌词</p>
              )}
            </Panel>

            <audio className="w-full" controls preload="none" src={api.candidates.audioUrl(candidate.id)} />

            <div className="flex items-center gap-2">
              <span className="flex-1 text-cap text-ink-4">
                {dirty ? '字段有改动，先保存再入库' : '确认无误就可以入库'}
              </span>
              <button
                type="button"
                onClick={() => void save()}
                disabled={!dirty || busy}
                className="h-9 rounded-full border border-line px-4 text-nav text-ink transition-colors hover:bg-surface-hover disabled:opacity-40"
              >
                保存修改
              </button>
              <button
                type="button"
                onClick={() => void discard()}
                disabled={busy}
                className="h-9 rounded-full border border-transparent px-4 text-nav text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-40"
              >
                不要这条
              </button>
              <button
                type="button"
                onClick={() => void approve()}
                disabled={busy || dirty}
                className="h-9 rounded-full bg-accent px-4 text-nav font-medium text-white transition-colors hover:brightness-110 disabled:opacity-40"
              >
                接受并入库
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface TagsForm {
  title: string;
  artist: string;
  album: string;
  album_artist: string;
  year: string;
  genre: string;
  track: string;
  disc: string;
}

function formOf(tags: CandidateTags | null | undefined): TagsForm {
  return {
    title: tags?.title ?? '',
    artist: (tags?.artists ?? []).join(' / '),
    album: (tags?.albums ?? []).join(' / '),
    album_artist: tags?.album_artist ?? '',
    year: tags?.year ?? '',
    genre: (tags?.genres ?? []).join(' / '),
    track: tags?.track != null ? String(tags.track) : '',
    disc: tags?.disc != null ? String(tags.disc) : '',
  };
}

function Field({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <>
      <span className="text-right text-lead text-ink-4">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 min-w-0 rounded-md border-0 bg-surface-hover px-3 text-lead text-ink outline-0"
      />
    </>
  );
}

function mmss(ms: number): string {
  const total = Math.round(ms / 1000);
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}