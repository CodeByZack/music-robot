import { useState } from 'react';
import type { ScrapePluginInfo } from '@music-robot/core';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';

/**
 * 插件开关标签（一簇 chip，点一下开 / 关）。
 *
 * 刮削页和「歌曲请求」页的下载源用同一套交互，以前各写了一遍（连 toast 文案都抄了）。
 * 现在只留这一份，两页各自 filter 出自己那类插件传进来。
 */
export function PluginChips({
  plugins,
  empty,
  onChanged,
}: {
  plugins: ScrapePluginInfo[];
  /** 一个都没有时显示的文案 */
  empty?: string;
  /** 开关成功后让调用方重拉清单（enabled 状态在后端） */
  onChanged?: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();

  if (plugins.length === 0) {
    return <span className="text-cap text-ink-4">{empty ?? '还没有插件。'}</span>;
  }

  async function toggle(file: string, enabled: boolean) {
    setBusy(file);
    try {
      await api.plugins.setEnabled(file, enabled);
      toast(enabled ? '已启用 ' + file : '已停用 ' + file);
      onChanged?.();
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      {plugins.map((p) => (
        <button
          key={p.file}
          type="button"
          role="switch"
          aria-checked={p.enabled}
          aria-label={(p.enabled ? '停用' : '启用') + '插件 ' + p.file}
          disabled={busy === p.file}
          onClick={() => void toggle(p.file, !p.enabled)}
          title={p.file + ' · ' + (p.capabilities.join(' · ') || '未声明能力')}
          className={[
            'rounded-full border px-3.5 py-1.5 text-note transition-colors disabled:opacity-40',
            p.enabled
              ? 'border-accent/40 bg-accent-soft font-medium text-accent'
              : 'border-line text-ink-4 hover:border-ink-4 hover:text-ink-2',
          ].join(' ')}
        >
          {p.name}
        </button>
      ))}
    </>
  );
}