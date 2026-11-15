import { useCallback, useState } from 'react';
import { Panel, PanelButton, PanelRow as Row, PanelAlert, PanelState, Tag } from '@/components/panel.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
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
  const toast = useToast();

  async function toggle(file: string, enabled: boolean) {
    setBusy(file);
    setErr(null);
    try {
      await api.plugins.setEnabled(file, enabled);
      toast(enabled ? `已启用 ${file}` : `已停用 ${file}`);
      reload();
    } catch (e) {
      setErr(messageOf(e));
    } finally {
      setBusy(null);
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
        hint="按文件名升序依次尝试、命中即停 —— 标签的顺序就是实际顺序。"
        actions={
          <PanelButton
            onClick={reloadPlugins}
            disabled={reloading}
            title="重新扫描插件目录（新丢进去的插件不用重启服务就能生效）"
          >
            {reloading ? '重新加载中…' : '重新加载'}
          </PanelButton>
        }
      >
        {/* 目录这一行就是这一节的前提条件：路径不存在时，下面「没有插件」不是空列表，是错的。 */}
        <div className="flex flex-wrap items-center gap-2.5 border-b border-line-weak py-3.5">
          <code
            className="min-w-0 flex-1 truncate font-mono text-note text-ink"
            title={data.dir}
          >
            {data.dir}
          </code>
          {/* 只有「目录不存在」需要点出来 —— 正常时这一行就是路径 + 启用数。 */}
          {!data.dir_exists && <Tag tone="accent">目录不存在</Tag>}
          <span className="shrink-0 text-cap text-ink-4 tabular-nums">
            启用 {scrapers.filter((p) => p.enabled).length} / {total}
          </span>
        </div>

        {/*
          插件是**一排标签按钮**，不是五行开关（用户 2026-11-06：「换成那种 tag button，
          选中就高亮，现在这个太占位置了」）。五个插件原来要吃掉五行、每行 70px；
          现在两行标签就装完，顺序仍然从左到右 = 实际尝试顺序。

          每个标签仍然保留 role="switch" + aria-checked：语义就是「开 / 关」，
          读屏会读成「netease，开关，开」，e2e（flow-04）也是按这个定位的。
          文件 / 能力 / 超时塞进 title —— 需要时悬停看，不需要时不占版面。
        */}
        {total === 0 ? (
          <PanelState>还没有加载到任何插件。</PanelState>
        ) : (
          <div className="flex flex-wrap gap-2 py-3.5">
            {scrapers.map((plugin) => (
              <button
                key={plugin.file}
                type="button"
                role="switch"
                aria-checked={plugin.enabled}
                aria-label={`${plugin.enabled ? '停用' : '启用'}插件 ${plugin.file}`}
                disabled={busy === plugin.file}
                onClick={() => toggle(plugin.file, !plugin.enabled)}
                title={`${plugin.file} · ${
                  plugin.capabilities.length > 0 ? plugin.capabilities.join(' · ') : '未声明能力'
                } · 超时 ${Math.round(plugin.timeout_ms / 1000)}s${
                  plugin.enabled ? '' : '（已停用）'
                }`}
                className={[
                  'rounded-full border px-3.5 py-1.5 text-note transition-colors disabled:opacity-40',
                  plugin.enabled
                    ? 'border-accent/40 bg-accent-soft font-medium text-accent'
                    : 'border-line text-ink-4 hover:border-ink-4 hover:text-ink-2',
                ].join(' ')}
              >
                {plugin.name}
              </button>
            ))}
          </div>
        )}

        {/* 三种「一个都没有」要说清是哪一种：目录不在 / 目录是空的 / 全被跳过了。 */}
        {!data.dir_exists && (
          <p className="py-3 text-note leading-5 text-accent">
            服务端看不到这个目录：刮削会把每首歌都标成<b>失败</b>（不是崩溃）。改{' '}
            <code className="font-mono">plugins.dir</code> 或环境变量{' '}
            <code className="font-mono">MR_PLUGINS_DIR</code> 后重启服务。
          </p>
        )}
        {data.dir_exists && total === 0 && data.skipped.length === 0 && (
          <p className="py-3 text-note leading-5 text-accent">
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
              label={<code className="font-mono text-note">{item.file}</code>}
              hint={item.reason}
            />
          ))}
        </Panel>
      )}
    </>
  );
}
