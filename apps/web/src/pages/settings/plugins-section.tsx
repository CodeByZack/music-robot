import { useCallback, useState } from 'react';
import { Panel, PanelButton, PanelRow as Row, PanelAlert, PanelState, Tag } from '@/components/panel.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { PluginList } from '@/components/plugin-list.tsx';
import { AddPluginDialog } from '@/components/add-plugin-dialog.tsx';
import { ProbeDialog } from '@/components/probe-dialog.tsx';
import { useConfirm } from '@/components/confirm.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 设置 → 刮削 → 插件（**仅 admin**）。
 *
 * 用户 2026-10-16 要的：能在界面上看到刮削插件的情况，并且**能单独开关某一个插件**。
 *
 * 三件事必须一眼可见（对应三类「刮削没工作但不知道为什么」）：
 *   1. **插件目录是哪个**、在不在 —— 配错了目录时清单永远是空的；
 *   2. **加载了什么、按什么顺序试** —— 顺序就是文件名升序（画布：顺序回退、命中即停），
 *      所以列表**绝不排序**，界面显示的顺序就是实际尝试顺序；
 *   3. **哪些文件被跳过了、为什么** —— 「坏掉的插件」与「没有插件」在界面上长得一样，
 *      不把原因露出来就只能去翻服务端日志。
 *
 * 2026-11-05 晚：原来拆成「插件目录 / 刮削插件 / 被跳过的文件」三个面板，其中前两个
 * 说的其实是同一件事（目录在不在、里面有什么），中间还重复了一遍「共 5 个」。现在并成
 * 一块：**目录一行 + 插件若干行 + 被跳过（有才显示）**。每行也删掉了 5 次重复的
 * 「并发 1 · 协议 v1」（全站默认值，除排查协议问题时没人看）。
 *
 * ⚠️ **开关是后端行为，不是前端过滤**：`PUT /api/plugins/{file}` 落库
 * （`server_settings` 的 `plugin.disabled.<文件名>`）并立刻重建刮削执行器。
 * 关掉之后重启服务仍然是关的。「重新加载」是给「往目录里丢/删了插件文件」用的。
 *
 * **不做**的：启用 / 停用之外的插件配置（超时、并发、命令）—— 画布明确
 * 「各插件自管，不进 DB」，那些值写在插件文件头的清单里。
 */
export function PluginsSection() {
  const load = useCallback(() => api.plugins.list(), []);
  const { data, error, loading, reload } = useAsync(load, []);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [probing, setProbing] = useState<string | null>(null);
  const toast = useToast();
  const confirm = useConfirm();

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
   * 拖完顺序 → 落库 → 重拉清单。
   *
   * 失败时不重排本地（组件已在松手时提交，服务端拒绝时只有 toast + 下次刷新回退）；
   * 这是可接受的：拖动本身是低风险操作，为它加一套回滚状态不值得。
   */
  async function reorderPlugins(scrapersOrder: string[]) {
    // 服务端存的是**一份全局顺序**（刮削 + 下载源）：只发刮削这一段的话，
    // 没列出的下载源会被当成「新插件」排到最后、彼此回到文件名顺序。
    const providers = (data?.plugins ?? [])
      .filter((p) => p.kind !== 'scraper')
      .map((p) => p.file);
    try {
      await api.plugins.reorder([...scrapersOrder, ...providers]);
      reload();
    } catch (e) {
      toast(messageOf(e));
      reload();
    }
  }

  async function reloadPlugins() {
    setBusy('__reload__');
    setErr(null);
    try {
      const res = await api.plugins.reload();
      toast(`插件已重新加载（${res.plugins.length} 个）`);
      reload();
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  if (error) {
    return (
      <Panel title="插件">
        <PanelState tone="bad">{error}</PanelState>
      </Panel>
    );
  }
  if (loading || !data) {
    return (
      <Panel title="插件">
        <PanelState>读取中…</PanelState>
      </Panel>
    );
  }

  // 这一页只管**刮削**插件。下载源（provider）在「歌曲请求」页里管，两条线分开。
  const scrapers = data.plugins.filter((p) => p.kind === 'scraper');
  const total = scrapers.length;
  const reloading = busy === '__reload__';

  return (
    <>
      {err && <PanelAlert>{err}</PanelAlert>}
      <Panel
        title="插件"
        hint="从上到下依次尝试、命中即停 —— 拖动行可以改顺序。单文件插件直接放 scraper/ 下。"
        actions={
          <>
            <PanelButton onClick={() => setAdding(true)} title="上传一个单文件插件">
              添加插件
            </PanelButton>
            <PanelButton
              onClick={reloadPlugins}
              disabled={reloading}
              title="重新扫描插件目录（新丢进去的插件不用重启服务就能生效）"
            >
              {reloading ? '重新加载中…' : '重新加载'}
            </PanelButton>
          </>
        }
      >
        {/* 目录这一行就是这一节的前提条件：路径不存在时，下面「没有插件」不是空列表，是错的。 */}
        <div className="flex flex-wrap items-center gap-2.5 border-b border-border/60 py-3.5">
          <code
            className="min-w-0 flex-1 truncate font-mono text-sm text-foreground"
            title={data.dirs.scraper}
          >
            {data.dirs.scraper}
          </code>
          {/* 只有「目录不存在」需要点出来 —— 正常时这一行就是路径 + 启用数。 */}
          {!data.dir_exists && <Tag tone="accent">目录不存在</Tag>}
          <span className="shrink-0 text-xs text-foreground/40 tabular-nums">
            启用 {scrapers.filter((p) => p.enabled).length} / {total}
          </span>
        </div>

        {/*
          行式列表（2026-11-20 从标签按钮改回来）。序号 = 尝试顺序，开关 = 是否参与，
          悬停露出的「测试 / 删除」是这个插件的两个动作。理由见 plugin-list.tsx 文件头。
        */}
        {total === 0 ? (
          <PanelState>还没有加载到任何插件。</PanelState>
        ) : (
          <PluginList
            plugins={scrapers}
            onChanged={reload}
            onProbe={setProbing}
            onDelete={(f) => void removePlugin(f)}
            onReorder={(files) => void reorderPlugins(files)}
          />
        )}

        {/* 三种「一个都没有」要说清是哪一种：目录不在 / 目录是空的 / 全被跳过了。 */}
        {!data.dir_exists && (
          <p className="py-3 text-sm leading-5 text-primary">
            服务端看不到这个目录：刮削会把每首歌都标成<b>失败</b>（不是崩溃）。改配置里的{' '}
            <code className="font-mono">plugins.dir</code> 或环境变量{' '}
            <code className="font-mono">MR_DATA_DIR</code>（插件目录跟着数据根走）后重启服务。
          </p>
        )}
        {data.dir_exists && total === 0 && data.skipped.length === 0 && (
          <p className="py-3 text-sm leading-5 text-primary">
            目录是空的。放一个单文件插件进去（可参考{' '}
            <code className="font-mono">plugins/examples/example.js</code>）再点「重新加载」。
          </p>
        )}
      </Panel>

      {data.skipped.length > 0 && (
        <Panel
          title="被跳过的文件"
          hint="它们在插件目录里，但没有参与刮削 —— 加载失败不会让服务启动失败，原因只能在这里看。"
        >
          {data.skipped.map((item) => (
            <Row
              key={`${item.file}-${item.reason}`}
              label={<code className="font-mono text-sm">{item.file}</code>}
              hint={item.reason}
            />
          ))}
        </Panel>
      )}

      {adding && (
        <AddPluginDialog kind="scraper" onClose={() => setAdding(false)} onDone={reload} />
      )}
      {probing !== null && <ProbeDialog file={probing} onClose={() => setProbing(null)} />}
    </>
  );
}
