import { useCallback, useState } from 'react';
import { Panel, PanelRow as Row, PanelAlert, PanelState, Tag } from '@/components/panel.tsx';
import { Toggle } from '@/components/toggle.tsx';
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

  async function toggle(file: string, enabled: boolean) {
    setBusy(file);
    setErr(null);
    try {
      await api.plugins.setEnabled(file, enabled);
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
      await api.plugins.reload();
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

  const total = data.plugins.length;
  const reloading = busy === '__reload__';

  return (
    <>
      {err && <PanelAlert>{err}</PanelAlert>}
      <Panel
        title="插件"
        hint="刮削时按文件名升序依次尝试、命中即停 —— 列表顺序就是实际顺序。"
        actions={
          <button
            type="button"
            onClick={reloadPlugins}
            disabled={reloading}
            title="重新扫描插件目录（新丢进去的插件不用重启服务就能生效）"
            className="h-8 shrink-0 rounded-full bg-surface px-3.5 text-note text-ink-2 transition-colors hover:bg-surface-hover disabled:opacity-40"
          >
            {reloading ? '重新加载中…' : '重新加载'}
          </button>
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
            启用 {data.enabled_count} / {total}
          </span>
        </div>

        {total === 0 ? (
          <PanelState>还没有加载到任何插件。</PanelState>
        ) : (
          data.plugins.map((plugin, index) => (
            <Row
              key={plugin.file}
              label={
                <>
                  <span className="mr-2 font-mono text-cap text-ink-4">#{index + 1}</span>
                  {plugin.name}
                </>
              }
              hint={
                <>
                  <span className="font-mono">{plugin.file}</span>
                  {' · '}
                  {plugin.capabilities.length > 0 ? plugin.capabilities.join(' · ') : '未声明能力'}
                  {` · 超时 ${Math.round(plugin.timeout_ms / 1000)}s`}
                </>
              }
            >
              <Toggle
                checked={plugin.enabled}
                disabled={busy === plugin.file}
                onChange={(next) => toggle(plugin.file, next)}
                label={`${plugin.enabled ? '停用' : '启用'}插件 ${plugin.file}`}
                title={plugin.enabled ? '停用：不再参与刮削' : '启用：参与刮削'}
              />
            </Row>
          ))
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
