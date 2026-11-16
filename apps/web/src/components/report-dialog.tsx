/**
 * 「标记这首歌有问题」小对话框：一个输入框 + 提交。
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

export function ReportDialog({ songId, onClose }: { songId: number; onClose: () => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      await api.reports.create(songId, note.trim() || undefined);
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
    <Dialog title="标记这首歌有问题" onClose={onClose}>
      {sent ? (
        <div className="p-4">
          <p className="text-nav text-ink-2">已标记。管理员会看到这条提醒。</p>
          <div className="mt-3 flex justify-end">
            <button
              onClick={onClose}
              className="h-8 rounded-full bg-surface px-4 text-note text-ink-2 hover:bg-surface-hover"
            >
              好
            </button>
          </div>
        </div>
      ) : (
        <div className="p-4">
          <p className="text-note leading-5 text-ink-3">
            说说哪里不对，比如「歌手写成了公众号名」。不写也行，点一下也算标记。
          </p>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={MAX_NOTE}
            placeholder="哪里不对？"
            className="mt-2.5 w-full resize-none rounded-md bg-surface px-3 py-2 text-nav text-ink outline-none focus:ring-1 focus:ring-accent"
          />
          {err && <p className="mt-2 text-cap leading-4 text-accent">{err}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <button
              onClick={onClose}
              className="h-8 rounded-full px-3 text-note text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
            >
              取消
            </button>
            <button
              onClick={submit}
              disabled={busy}
              className="h-8 rounded-full bg-accent-strong px-4 text-note font-medium text-canvas transition-colors hover:brightness-95 disabled:opacity-40"
            >
              {busy ? '提交中…' : '提交'}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
