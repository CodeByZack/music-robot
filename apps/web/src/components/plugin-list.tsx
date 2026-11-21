import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ScrapePluginInfo } from '@music-robot/core';
import { Toggle } from '@/components/toggle.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';

/** 能力表的英文取值 → 界面上的汉字。未知取值原样显示（插件的自由字段）。 */
const CAPABILITY_TEXT: Record<string, string> = {
  metadata: '元数据',
  cover: '封面',
  lyrics: '歌词',
  download: '下载',
};

function capabilitiesOf(p: ScrapePluginInfo): string {
  if (p.capabilities.length === 0) return '未声明能力';
  return p.capabilities.map((c) => CAPABILITY_TEXT[c] ?? c).join(' · ');
}

/**
 * 插件列表（刮削 / 下载源共用）。
 *
 * 2026-11-20 从「一排标签按钮」改成**行**：标签那版有三个毛病 ——
 * 1. 标签长得和右上角「添加插件 / 重新加载」一模一样，看不出它是开关；
 * 2. 悬停动作条虽然 opacity-0，但**仍占位置**，每个标签后面拖着一截看不见的空白，
 *    整行间距变成不可解释的随机值（用户截图：「看起来怪怪的」）；
 * 3. 顺序是这一页的核心信息（依次尝试、命中即停），标签从左到右读不出先后。
 *
 * 每行 = 序号 + 文件名 + 能力 + 测试/删除 + 开关；传了 `onReorder` 就能拖行换顺序
 * （2026-11-20 用户要求：顺序在列表里拖，而不是靠文件名前缀）。
 *
 * 关掉只是把它从尝试序列里摘掉，**文件不动**；重开立刻生效（后端落库 + 重建执行器）。
 */
export function PluginList({
  plugins,
  empty,
  onChanged,
  onProbe,
  onDelete,
  onReorder,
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
  /** 传了就允许拖拽排序；松手时把**新的整份顺序**交回去（失败由调用方 toast） */
  onReorder?: (files: string[]) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const toast = useToast();
  /**
   * 正在拖的文件名。
   *
   * **必须同时留一份 ref**：dragstart 里 setState 不一定赶得上第一次 dragover
   * （实测 Playwright 的 dragAndDrop 就是这种情况，于是整次拖动毫无反应）。
   * ref 管逻辑，state 只管样式。
   */
  const [dragFile, setDragFile] = useState<string | null>(null);
  const dragRef = useRef<string | null>(null);
  /** 拖到一半按 Esc 取消时用来还原（松手提交成功就不需要了） */
  const snapshot = useRef<string[] | null>(null);

  // 服务端顺序变了（首次加载 / 装了一个 / 拖完重新拉回来）就跟着走。
  const serverKey = plugins.map((p) => p.file).join('|');
  const [order, setOrder] = useState<string[]>(() => plugins.map((p) => p.file));
  useEffect(() => {
    setOrder(serverKey.split('|').filter(Boolean));
    // serverKey 变了就重置；plugins 的引用每次刷新都变，不能当依赖
  }, [serverKey]);

  const byFile = new Map(plugins.map((p) => [p.file, p]));
  const ordered: ScrapePluginInfo[] = [];
  for (const file of order) {
    const p = byFile.get(file);
    if (p) ordered.push(p);
  }
  // 新装进来的插件不在 order 里：排在最后（与服务端的兜底一致）
  for (const p of plugins) {
    if (!order.includes(p.file)) ordered.push(p);
  }

  if (plugins.length === 0) {
    return <p className="py-3 text-sm text-foreground/40">{empty ?? '还没有插件。'}</p>;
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

  /** 拖到谁头上就插到谁前面（视觉上边拖边让位，松手才落库） */
  /**
   * 拖到哪一行就把它让开：**往下拖插到目标之后，往上拖插到目标之前**。
   *
   * 之前一律「插到目标之前」，于是「把第一行拖到第二行」算出来的结果和原来一模一样
   * ——看着就是拖了没反应（实测两行的列表怎么拖都不动）。
   */
  function moveOver(target: string) {
    const dragged = dragRef.current;
    if (!dragged || dragged === target) return;
    setOrder((prev) => {
      const from = prev.indexOf(dragged);
      const to = prev.indexOf(target);
      if (from < 0 || to < 0 || from === to) return prev;
      const next = prev.filter((f) => f !== dragged);
      const at = next.indexOf(target);
      next.splice(from < to ? at + 1 : at, 0, dragged);
      return next;
    });
  }

  function commit() {
    if (!onReorder) return;
    const files = ordered.map((p) => p.file);
    if (files.join('|') !== serverKey) onReorder(files);
  }

  return (
    <div className="divide-y divide-border/60">
      {ordered.map((p, i) => (
        <div
          key={p.file}
          className={[
            'group flex items-center gap-3 py-2.5 transition-opacity',
            dragFile === p.file ? 'opacity-40' : '',
            onReorder ? 'cursor-grab active:cursor-grabbing' : '',
          ].join(' ')}
          draggable={onReorder ? true : undefined}
          onDragStart={(e) => {
            snapshot.current = order;
            dragRef.current = p.file;
            setDragFile(p.file);
            e.dataTransfer.effectAllowed = 'move';
            // Firefox 不 setData 就不算拖拽
            e.dataTransfer.setData('text/plain', p.file);
          }}
          onDragOver={(e) => {
            if (!dragRef.current) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            moveOver(p.file);
          }}
          onDrop={(e) => {
            e.preventDefault();
            snapshot.current = null;
            commit();
            dragRef.current = null;
            setDragFile(null);
          }}
          onDragEnd={() => {
            // 拖到窗口外 / 按 Esc 取消：还原到拖之前
            if (snapshot.current) {
              setOrder(snapshot.current);
              snapshot.current = null;
            }
            dragRef.current = null;
            setDragFile(null);
          }}
        >
          <span
            className="w-3.5 shrink-0 text-xs text-muted-foreground tabular-nums select-none"
            title={onReorder ? '按住拖动可以换顺序' : undefined}
          >
            {i + 1}
          </span>
          <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
            <span
              className={[
                'truncate font-mono text-sm',
                p.enabled ? 'text-foreground' : 'text-foreground/40',
              ].join(' ')}
              title={p.path}
            >
              {p.file}
            </span>
            <span className="shrink-0 truncate text-xs text-foreground/40">{capabilitiesOf(p)}</span>
          </div>
          {(onProbe || onDelete) && (
            <div className="flex shrink-0 items-center gap-3 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              {onProbe && (
                <button
                  type="button"
                  onClick={() => onProbe(p.file)}
                  className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  测试
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  onClick={() => onDelete(p.file)}
                  className="text-xs text-foreground/40 transition-colors hover:text-destructive"
                >
                  删除
                </button>
              )}
            </div>
          )}
          <Toggle
            checked={p.enabled}
            disabled={busy === p.file}
            label={(p.enabled ? '停用' : '启用') + '插件 ' + p.file}
            onChange={(next) => void toggle(p.file, next)}
          />
        </div>
      ))}
    </div>
  );
}
