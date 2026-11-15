import { useState } from 'react';
import type { SongRequest } from '@music-robot/core';
import { Act } from '@/components/act.tsx';

/**
 * 就地改请求的歌曲信息。
 *
 * 起因（实测）：提交时忘填歌手 → 下回来是别人唱的同名歌。这时候正确的动作是
 * 「补上歌手再重搜」，而不是删掉重提（那会丢掉票数）。保存后后端会把该请求下
 * 待确认的候选全部作废，所以下一步一定是重新搜索。
 */
export function MetaEditor({
  req,
  busy,
  onSave,
  onCancel,
}: {
  req: SongRequest;
  busy: boolean;
  onSave: (meta: { title: string; artist: string; album: string; note: string }) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(req.title);
  const [artist, setArtist] = useState(req.artist ?? '');
  const [album, setAlbum] = useState(req.album ?? '');
  const [note, setNote] = useState(req.note ?? '');

  const dirty =
    title !== req.title ||
    artist !== (req.artist ?? '') ||
    album !== (req.album ?? '') ||
    note !== (req.note ?? '');

  return (
    <div className="mt-3 rounded-lg border border-line-weak bg-black/25 p-3">
      <p className="mb-2 text-cap text-ink-3">
        改完信息后，这条请求下待确认的候选会作废 —— 重新点「搜索下载」按新信息再搜一次
      </p>
      <div className="grid grid-cols-[76px_minmax(0,1fr)] items-center gap-x-2 gap-y-2">
        <span className="text-right text-cap text-ink-4">歌名</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} className={FIELD} />
        <span className="text-right text-cap text-ink-4">歌手</span>
        <input
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
          placeholder="补上歌手，搜到的就不会是别人唱的了"
          className={FIELD}
        />
        <span className="text-right text-cap text-ink-4">专辑</span>
        <input value={album} onChange={(e) => setAlbum(e.target.value)} className={FIELD} />
        <span className="text-right text-cap text-ink-4">备注</span>
        <input value={note} onChange={(e) => setNote(e.target.value)} className={FIELD} />
      </div>
      <div className="mt-3 flex gap-2">
        <Act
          onClick={() => onSave({ title, artist, album, note })}
          disabled={busy || !title.trim() || !dirty}
          primary
        >
          保存
        </Act>
        <Act onClick={onCancel}>取消</Act>
      </div>
    </div>
  );
}

/** 编辑器里的小输入框（和拒绝理由那条同款）。 */
const FIELD =
  'h-8 min-w-0 rounded-md border-0 bg-surface-hover px-3 text-note text-ink outline-0 placeholder:text-ink-4';

