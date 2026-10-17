import { useCallback, useState } from 'react';
import type { PluginInventory, ScrapePluginInfo } from '@music-robot/core';
import { Panel, PanelRow as Row } from '@/components/panel.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 设置 → 插件（**设置页的一个分节，仅 admin**）。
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

  const inventory = data;

  return (
    <>
      {err && <p className="mb-4 rounded-md bg-accent-soft px-4 py-3 text-note text-accent">{err}</p>}

      {error ? (
        <Panel title="插件目录">
          <p className="py-8 text-center text-nav text-ink-3">{error}</p>
        </Panel>
      ) : loading || !inventory ? (
        <Panel title="插件目录">
          <p className="py-8 text-center text-nav text-ink-4">读取中…</p>
        </Panel>
      ) : (
        <>
          <DirPanel
            inventory={inventory}
            busy={busy === '__reload__'}
            onReload={reloadPlugins}
          />
          <PluginsPanel
            inventory={inventory}
            busyFile={busy === '__reload__' ? null : busy}
            onToggle={toggle}
          />
          {inventory.skipped.length > 0 && <SkippedPanel inventory={inventory} />}
        </>
      )}
    </>
  );
}

/** 「插件目录」面板：目录在哪、在不在、有几个在跑 + 重新加载。 */
function DirPanel({
  inventory,
  busy,
  onReload,
}: {
  inventory: PluginInventory;
  busy: boolean;
  onReload: () => void;
}) {
  const total = inventory.plugins.length;
  const on = inventory.enabled_count;
  return (
    <Panel
      title="插件目录"
      actions={
        <button
          type="button"
          onClick={onReload}
          disabled={busy}
          title="重新扫描插件目录（新丢进去的插件不用重启服务就能生效）"
          className="h-[34px] shrink-0 rounded-full bg-surface px-3.5 text-nav transition-colors hover:bg-surface-hover disabled:opacity-40"
        >
          {busy ? '重新加载中…' : '重新加载'}
        </button>
      }
    >
      <div className="flex flex-wrap items-center gap-2.5">
        {inventory.dir_exists ? (
          <span className="shrink-0 rounded-full bg-white/8 px-2 py-[3px] text-xs text-ink-2">
            目录存在
          </span>
        ) : (
          <span className="shrink-0 rounded-full bg-accent-soft px-2 py-[3px] text-xs text-accent">
            目录不存在
          </span>
        )}
        <code className="min-w-0 flex-1 truncate font-mono text-xs text-ink" title={inventory.dir}>
          {inventory.dir}
        </code>
      </div>

      <p className="mt-3 text-xs text-ink-3">
        启用 <span className="text-ink">{on}</span> / 共 <span className="text-ink">{total}</span> 个
        刮削插件。刮削时<b>按文件名升序依次尝试、命中即停</b>（下面列表的顺序就是实际顺序）。
      </p>

      {!inventory.dir_exists && (
        <p className="mt-2 text-xs text-accent">
          服务端看不到这个目录：路径拼错、或者进程权限不够。此时刮削会把每一首歌都标记为
          <b>失败</b>（不是崩溃）。改 <code className="font-mono">plugins.dir</code> 或环境变量
          <code className="ml-1 font-mono">MR_PLUGINS_DIR</code> 后重启服务。
        </p>
      )}
      {inventory.dir_exists && total === 0 && inventory.skipped.length === 0 && (
        <p className="mt-2 text-xs text-accent">
          目录是空的：往里面放一个单文件插件（可参考仓库里的{' '}
          <code className="font-mono">plugins/examples/example.js</code>）再点「重新加载」。
        </p>
      )}
    </Panel>
  );
}

/** 「刮削插件」面板：一行一个插件，右边是开关。 */
function PluginsPanel({
  inventory,
  busyFile,
  onToggle,
}: {
  inventory: PluginInventory;
  busyFile: string | null;
  onToggle: (file: string, enabled: boolean) => void;
}) {
  return (
    <Panel title="刮削插件">
      {inventory.plugins.length === 0 ? (
        <p className="py-8 text-center text-nav text-ink-4">还没有加载到任何插件。</p>
      ) : (
        inventory.plugins.map((plugin, index) => (
          <PluginRow
            key={plugin.file}
            plugin={plugin}
            index={index}
            busy={busyFile === plugin.file}
            onToggle={onToggle}
          />
        ))
      )}
    </Panel>
  );
}

/**
 * 一个插件 = 一行。
 *
 * 顺序号（`#1` `#2`…）不是装饰：**它就是这个插件在刮削时的尝试次序**，
 * 而次序完全由文件名前缀决定（`10-xxx.js` 在 `20-yyy.js` 之前）。
 * 想调顺序就去改文件名，界面不提供拖拽 —— 拖拽改不了文件名，改了也不会生效。
 */
function PluginRow({
  plugin,
  index,
  busy,
  onToggle,
}: {
  plugin: ScrapePluginInfo;
  index: number;
  busy: boolean;
  onToggle: (file: string, enabled: boolean) => void;
}) {
  const caps = plugin.capabilities.length > 0 ? plugin.capabilities.join(' · ') : '未声明能力';
  return (
    <Row
      label={
        <>
          <span className="mr-2 font-mono text-xs text-ink-4">#{index + 1}</span>
          {plugin.name}
          <code className="ml-2 font-mono text-xs text-ink-4">{plugin.file}</code>
        </>
      }
      hint={
        <>
          {caps} · 超时 {Math.round(plugin.timeout_ms / 1000)}s · 并发 {plugin.max_concurrency} ·
          协议 v{plugin.protocol}
        </>
      }
    >
      <button
        type="button"
        role="switch"
        aria-checked={plugin.enabled}
        aria-label={`${plugin.enabled ? '停用' : '启用'}插件 ${plugin.file}`}
        disabled={busy}
        onClick={() => onToggle(plugin.file, !plugin.enabled)}
        title={plugin.enabled ? '停用：不再参与刮削' : '启用：参与刮削'}
        className={[
          'relative h-[23px] w-10 shrink-0 rounded-full transition-colors disabled:opacity-40',
          plugin.enabled ? 'bg-accent' : 'bg-white/16',
        ].join(' ')}
      >
        <span
          className={[
            'absolute top-[3px] left-[3px] size-[17px] rounded-full bg-ink transition-transform',
            plugin.enabled ? 'translate-x-[17px]' : '',
          ].join(' ')}
        />
      </button>
    </Row>
  );
}

/** 「被跳过的文件」面板 —— 坏插件与「没有插件」不能长得一样。 */
function SkippedPanel({ inventory }: { inventory: PluginInventory }) {
  return (
    <Panel title="被跳过的文件">
      <p className="mb-2 text-xs text-ink-3">
        这些文件在插件目录里，但<b>没有</b>参与刮削。加载失败的插件不会让服务启动失败，
        所以原因必须在这里看 —— 服务端日志里也有一份。
      </p>
      {inventory.skipped.map((item) => (
        <Row key={`${item.file}-${item.reason}`} label={item.file} hint={item.reason} />
      ))}
    </Panel>
  );
}
