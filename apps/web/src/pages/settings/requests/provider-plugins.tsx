import { useCallback, useState } from 'react';
import { Panel, PanelButton, PanelState } from '@/components/panel.tsx';
import { PluginChips } from '@/components/plugin-chips.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 下载源（provider 插件）—— 独立一张 Panel，结构照抄「刮削管理 → 插件」那块。
 *
 * 为什么放在「歌曲请求」页而不是「刮削管理」：它只服务于「搜索下载」这一件事 ——
 * 刮削插件负责**补元数据**，provider 负责**把音频下回来**。两条线放在一个列表里，
 * 人会以为换个 provider 就能补标签（用户 2026-11-14 明确要求分开）。
 *
 * 2026-11-16：原来是请求列表卡片里的一条「下载源 ⋯ 重新加载」分隔行，夹在工具条下面
 * 读起来像过滤项；用户要求「单独一个 panel」。现在和刮削页的插件块同构：
 * 标题 + 一句说明 + 右侧「重新加载」+ 标签按钮。
 */
export function ProviderPlugins() {
  const load = useCallback(() => api.plugins.list(), []);
  const { data, error, loading, reload } = useAsync(load, []);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();

  const providers = (data?.plugins ?? []).filter((p) => p.kind === 'provider');
  const reloading = busy === '__reload__';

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
    <Panel
      title="下载源"
      hint="把音频下回来的那一步；和刮削插件是两条线，这里只影响「搜索下载」。"
      actions={
        <PanelButton
          onClick={() => void reloadPlugins()}
          disabled={reloading}
          title="重新扫描插件目录（新丢进去的插件不用重启服务就能生效）"
        >
          {reloading ? '重新加载中…' : '重新加载'}
        </PanelButton>
      }
    >
      {error ? (
        <PanelState tone="bad">{error}</PanelState>
      ) : loading ? (
        <PanelState>读取中…</PanelState>
      ) : (
        <div className="flex flex-wrap items-center gap-2 py-1">
          <PluginChips
            plugins={providers}
            onChanged={reload}
            empty="没有下载插件 —— 把 kind=provider 的插件丢进 plugins 目录"
          />
          {providers.length > 0 && (
            <span className="ml-auto text-cap text-ink-4 tabular-nums">
              启用 {providers.filter((p) => p.enabled).length} / {providers.length}
            </span>
          )}
        </div>
      )}
    </Panel>
  );
}
