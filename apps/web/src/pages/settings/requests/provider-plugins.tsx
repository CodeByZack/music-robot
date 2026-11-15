import { useCallback, useState } from 'react';
import { PluginChips } from '@/components/plugin-chips.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 下载源（provider 插件）。
 *
 * 为什么放在「歌曲请求」页而不是「刮削管理」：它只服务于「搜索下载」这一件事 ——
 * 刮削插件负责**补元数据**，provider 负责**把音频下回来**。两条线放在一个列表里，
 * 人会以为换个 provider 就能补标签（用户 2026-11-14 明确要求分开）。
 *
 * 交互沿用刮削页那套标签按钮（点了就开关），开关是**后端行为**（落库 + 下次构建生效）。
 */
export function ProviderPlugins() {
  const load = useCallback(() => api.plugins.list(), []);
  const { data, reload } = useAsync(load, []);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();

  const providers = (data?.plugins ?? []).filter((p) => p.kind === 'provider');

  async function reloadPlugins() {
    setBusy('__reload__');
    try {
      await api.plugins.reload();
      toast('已重新扫描插件目录');
      reload();
    } catch (e) {
      toast(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line-weak pt-3">
      <span className="text-cap text-ink-4">下载源</span>
      <PluginChips
        plugins={providers}
        onChanged={reload}
        empty="没有下载插件 —— 把 kind=provider 的插件丢进 plugins 目录"
      />
      <span className="flex-1" />
      <button
        type="button"
        onClick={() => void reloadPlugins()}
        disabled={busy === '__reload__'}
        className="rounded-full px-2.5 py-1 text-cap text-ink-4 transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-40"
      >
        重新加载
      </button>
    </div>
  );
}

