import { useState, type ReactNode } from 'react';
import type { ScrapePluginInfo } from '@music-robot/core';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';

/**
 * 插件开关标签（一簇 chip，点一下开 / 关）。
 *
 * 刮削页和「歌曲请求」页的下载源用同一套交互。2026-11-17 起每个 chip 右侧在
 * 悬停时露出两个小动作：测试 / 删除（调用方传了回调才显示）。
 */
export function PluginChips({
  plugins,
  empty,
  onChanged,
  onProbe,
  onDelete,
}: {
  plugins: ScrapePluginInfo[];
  /** 一个都没有时显示的文案 */
  empty?: ReactNode;
  /** 开关成功后让调用方重拉清单（enabled 状态在后端） */
  onChanged?: () => void;
  /** 传了才显示「测试」动作 */
  onProbe?: (file: string) => void;
  /** 传了才显示「删除」动作 */
  onDelete?: (file: string) => void;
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
        <span key={p.file} className="group/chip inline-flex items-center">
          <button
            type="button"
            role="switch"
            aria-checked={p.enabled}
            aria-label={(p.enabled ? '停用' : '启用') + '插件 ' + p.file}
            disabled={busy === p.file}
            onClick={() => void toggle(p.file, !p.enabled)}
            title={p.file + ' · ' + (p.capabilities.join(' · ') || '未声明能力')}
            className={[
              'rounded-md border px-3 py-1.5 text-note transition-colors disabled:opacity-40',
              p.enabled
                ? 'border-accent/40 bg-accent-soft font-medium text-accent'
                : 'border-line text-ink-4 hover:border-ink-4 hover:text-ink-2',
              onProbe || onDelete ? 'rounded-r-none' : '',
            ].join(' ')}
          >
            {p.file}
          </button>
          {(onProbe || onDelete) && (
            <span className="flex items-center rounded-r-md border border-l-0 border-line opacity-0 transition-opacity group-hover/chip:opacity-100 focus-within:opacity-100">
              {onProbe && (
                <button
                  type="button"
                  onClick={() => onProbe(p.file)}
                  title={'测试 ' + p.file}
                  aria-label={'测试插件 ' + p.file}
                  className="flex h-[30px] items-center px-1.5 text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  <svg className="ico-sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
                    <path d="M6 2.5v4L2.8 12a1 1 0 0 0 .86 1.5h8.68A1 1 0 0 0 13.2 12L10 6.5v-4" />
                    <path d="M5 2.5h6" />
                  </svg>
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(p.file)}
                  title={'删除 ' + p.file}
                  aria-label={'删除插件 ' + p.file}
                  className="flex h-[30px] items-center px-1.5 text-ink-4 transition-colors hover:bg-surface-hover hover:text-danger"
                >
                  <svg className="ico-xs" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
                    <path d="M4 4l8 8M12 4l-8 8" />
                  </svg>
                </button>
              )}
            </span>
          )}
        </span>
      ))}
    </>
  );
}
