/**
 * 「标记这首歌有问题」小对话框：原因 chips + 一个输入框 + 提交。
 *
 * 它只是一个**提醒** —— 提交后不会改歌曲的任何字段，管理员在设置页看到、
 * 自己改好歌之后把状态标成完成。
 */
import { useState } from 'react';
import { Dialog } from '@/components/dialog.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';

/** 与后端 `MAX_NOTE_CHARS` 对齐（前端先拦，报错更快）。 */
const MAX_NOTE = 128;

/** 原因只是备注的前缀，后端仍然只收一条 note。 */
const REASONS = ['标签错误', '音频损坏', '封面缺失', '其他'];

export function ReportDialog({
  songId,
  song,
  onClose,
}: {
  songId: number;
  song?: { title?: string | null; artists?: string | null };
  onClose: () => void;
}) {
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const text = [reason, note.trim()].filter(Boolean).join('：');
      await api.reports.create(songId, text || undefined);
      // ⚠️ 这里**不能**通知父组件关掉对话框：那样「已标记」一闪都看不到。
      // 关窗由用户点「好」或 Esc 决定（2026-10-22 实测踩到）。
      setSent(true);
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="标记问题" onClose={onClose}>
      {sent ? (
        <div className="px-4 pb-4">
          <p className="text-nav text-ink-2">已标记。管理员会看到这条提醒。</p>
          <div className="mt-3 flex justify-end">
            <button
              onClick={onClose}
              className="h-[34px] rounded-full bg-accent-strong px-4 text-note font-medium text-canvas transition-colors hover:brightness-95"
            >
              好
            </button>
          </div>
        </div>
      ) : (
        <div className="px-4 pb-4">
          {(song?.title || song?.artists) && (
            <p className="mb-2.5 text-note text-ink-3">
              {song?.title ?? '（无标题）'}
              {song?.artists ? ` · ${song.artists}` : ''}
            </p>
          )}
          <div className="mb-2.5 flex flex-wrap gap-1.5">
            {REASONS.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={reason === r}
                onClick={() => setReason(reason === r ? null : r)}
                className={[
                  'h-7 rounded-full border px-3 text-cap transition-colors',
                  reason === r
                    ? 'border-white/20 bg-white/10 text-ink'
                    : 'border-line text-ink-3 hover:text-ink',
                ].join(' ')}
              >
                {r}
              </button>
            ))}
          </div>
          <label className="block text-cap text-ink-3" htmlFor="report-note">
            补充说明（可选）
          </label>
          <textarea
            id="report-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={MAX_NOTE}
            placeholder="哪里不对？"
            className="mt-1.5 w-full resize-none rounded-md border border-line bg-black/20 px-3 py-2.5 text-nav text-ink outline-none transition-colors placeholder:text-ink-4 focus:border-white/20 focus:bg-black/30"
          />
          {err && <p className="mt-2 text-cap leading-4 text-accent">{err}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button
              onClick={onClose}
              className="h-[34px] rounded-full border border-line px-4 text-note text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
            >
              取消
            </button>
            <button
              onClick={submit}
              disabled={busy}
              className="h-[34px] rounded-full bg-accent-strong px-4 text-note font-medium text-canvas transition-colors hover:brightness-95 disabled:opacity-40"
            >
              {busy ? '提交中…' : '提交'}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
