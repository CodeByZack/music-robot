import { useCallback, useState } from 'react';
import { AddPluginDialog } from '@/components/add-plugin-dialog.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { Panel, PanelButton, PanelState } from '@/components/panel.tsx';
import { PluginList } from '@/components/plugin-list.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 「歌曲请求」页的**插件**面板（下载源，kind = provider）。
 *
 * 为什么放在这一页而不是「刮削管理」：它只服务于「搜索下载」这一件事 ——
 * 刮削插件负责**补元数据**，provider 负责**把音频下回来**。两条线放在一个列表里，
 * 人会以为换个 provider 就能补标签（用户 2026-11-14 明确要求分开）。
 *
 * 2026-11-16：原来是请求列表卡片里的一条「下载源 ⋯ 重新加载」分隔行，夹在工具条下面
 * 读起来像过滤项；用户要求「单独一个 panel」。
 * 2026-11-20：标题从「下载源」改成「插件」（说清它到底是插件，只是用途不同），
 * 并接上拖拽排序 —— 列表与开关本来就和刮削页共用 PluginList，这里补的只是
 * onReorder。
 */
export function ProviderPlugins() {
  const load = useCallback(() => api.plugins.list(), []);
  const { data, error, initialLoading, reload } = useAsync(load, []);
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);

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

  /**
   * 删除一个下载源插件（单文件或整个插件目录，与刮削页同一套口径）。
   *
   * 左右两栏都调同一个接口 —— 插件是同一份清单，只是在两个分节里各显示自己那一类。
   */
  async function removePlugin(file: string) {
    const ok = await confirm({
      title: '删除插件 ' + file,
      body: '单文件插件会删掉那个脚本；目录形式的插件（带 bin/ 的）会连整个目录一起删。开关记录一并清掉，不可撤销。',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.plugins.remove(file);
      toast('已删除 ' + file);
      reload();
    } catch (e) {
      toast(messageOf(e));
    }
  }

  /**
   * 拖完顺序 → 落库。
   *
   * 服务端存的是**一份全局顺序**（刮削 + 下载源），所以这里要把刮削那一段原样拼回去：
   * 只发下载源的话，没列出的刮削插件会被当成「新插件」排到最后、顺序回到文件名。
   */
  async function reorderPlugins(providersOrder: string[]) {
    const scrapers = (data?.plugins ?? [])
      .filter((p) => p.kind !== 'provider')
      .map((p) => p.file);
    try {
      await api.plugins.reorder([...scrapers, ...providersOrder]);
      reload();
    } catch (e) {
      toast(messageOf(e));
      reload();
    }
  }

  return (
    <>
    <Panel
      title="插件"
      hint="下载源插件（kind = provider）：单文件直接放 provider/ 下；要带二进制等附属文件时，做成 provider/<名字>/plugin.js 的目录形式（yt-dlp 就是这样）。顺序就是尝试顺序，前一个失败才试下一个。"
      actions={
        <>
          {providers.length > 0 && (
            <span className="text-xs text-foreground/40 tabular-nums">
              启用 {providers.filter((p) => p.enabled).length} / {providers.length}
            </span>
          )}
          <PanelButton onClick={() => setAdding(true)} title="上传一个单文件插件（下载源）">
            添加插件
          </PanelButton>
          <PanelButton
            onClick={() => void reloadPlugins()}
            disabled={reloading}
            title="重新扫描插件目录（新丢进去的插件不用重启服务就能生效）"
          >
            {reloading ? '重新加载中…' : '重新加载'}
          </PanelButton>
        </>
      }
    >
      {error ? (
        <PanelState tone="bad">{error}</PanelState>
      ) : initialLoading ? (
        <PanelState>读取中…</PanelState>
      ) : (
        <>
          {/* 这一栏的落点：目录名 = kind，刮削那栏显示的是 scraper/ */}
          <div className="flex flex-wrap items-center gap-2.5 border-b border-border/60 py-3.5">
            <code
              className="min-w-0 flex-1 truncate font-mono text-sm text-foreground"
              title={data?.dirs.provider}
            >
              {data?.dirs.provider}
            </code>
          </div>
          <PluginList
            plugins={providers}
            onChanged={reload}
            onDelete={(f) => void removePlugin(f)}
            onReorder={(files) => void reorderPlugins(files)}
            empty="没有下载源插件 —— 点右上角「添加插件」上传一个，或把文件放进这个目录后点「重新加载」。"
          />
        </>
      )}
    </Panel>

      {adding && <AddPluginDialog kind="provider" onClose={() => setAdding(false)} onDone={reload} />}
    </>
  );
}
