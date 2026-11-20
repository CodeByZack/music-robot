import { useEffect, useState } from 'react';
import type { PluginProbeResult, Song } from '@music-robot/core';
import { Button } from '@/components/button.tsx';
import { Dialog } from '@/components/dialog.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';

/**
 * 试跑一个刮削插件（2026-11-17）。
 *
 * 为什么要有它：装上插件≠能用。这里拿一条**真实请求**去打一次插件（只一次），
 * 把候选、耗时、错误原样摆出来 —— 缺网络、缺运行环境、清单写错、被站点风控，
 * 在这都能一眼看出来，而不是等用户点「开始刮削」再猜。
 *
 * 只跑一次：不写库、不动曲库、不落封面。
 */
export function ProbeDialog({
  file,
  onClose,
}: {
  /** 插件文件名（开关与尝试顺序的身份） */
  file: string;
  onClose: () => void;
}) {
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [songs, setSongs] = useState<Song[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PluginProbeResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 从曲库里挑一首当样本：比手打更贴近真实请求（有歌手、有时长）。
  useEffect(() => {
    let alive = true;
    void api.library
      .list({ page_size: 100, sort: '-added_at' })
      .then((page) => {
        if (alive) setSongs(page.items ?? []);
      })
      .catch(() => {
        // 取不到就退回手填，不是错误
      });
    return () => {
      alive = false;
    };
  }, []);

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await api.plugins.probe(file, { title, artist: artist || undefined });
      setResult(r);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={`测试 ${file}`} onClose={onClose} width={560}>
      <div className="space-y-4 px-4 pb-4">
        {songs.length > 0 && (
          <label className="block text-cap text-ink-3">
            从曲库挑一首
            <select
              className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 text-note text-ink outline-0 focus:border-ink-4"
              defaultValue=""
              onChange={(e) => {
                const s = songs.find((x) => String(x.id) === e.target.value);
                if (s) {
                  setTitle(s.title ?? '');
                  setArtist(s.artists ?? '');
                }
              }}
            >
              <option value="">（手动填写下面的歌名 / 歌手）</option>
              {songs.map((s) => (
                <option key={s.id} value={s.id}>
                  {(s.title ?? '（无标题）') + ' — ' + (s.artists ?? '未知')}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="grid grid-cols-2 gap-2">
          <label className="text-cap text-ink-3">
            歌名
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 text-note text-ink outline-0 focus:border-ink-4"
            />
          </label>
          <label className="text-cap text-ink-3">
            歌手
            <input
              value={artist}
              onChange={(e) => setArtist(e.target.value)}
              className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 text-note text-ink outline-0 focus:border-ink-4"
            />
          </label>
        </div>

        {result && (
          <div className="space-y-2 rounded-md border border-line bg-surface px-3 py-2.5">
            <p className={result.ok ? 'text-note text-ink' : 'text-note text-danger'}>
              {result.ok
                ? `通过 · ${result.ms} ms · 候选 ${result.candidates.length} 条`
                : `失败 · ${result.ms} ms`}
            </p>
            {!result.ok && result.error && (
              <p className="text-cap text-ink-3">{result.error}</p>
            )}
            {result.ok && result.candidates.length === 0 && (
              <p className="text-cap text-ink-4">插件能跑，但这个关键词没有搜到结果 —— 换一首再试。</p>
            )}
            {result.candidates.map((c, i) => (
              <div key={i} className="flex items-baseline gap-2 text-cap text-ink-2">
                <span className="w-4 shrink-0 text-ink-4 tabular-nums">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate">
                  {[c.title, c.artist, c.album].filter(Boolean).join(' · ') || '（无标签）'}
                </span>
                <span className="shrink-0 text-ink-4 tabular-nums">
                  {c.confidence.toFixed(2)}
                </span>
              </div>
            ))}
          </div>
        )}

        {error && <p className="rounded-md bg-surface px-3 py-2 text-cap text-danger">{error}</p>}

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="secondary" onClick={onClose}>
            关闭
          </Button>
          <Button onClick={() => void run()} disabled={busy || title.trim() === ''}>
            {busy ? '测试中…' : '开始测试'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
