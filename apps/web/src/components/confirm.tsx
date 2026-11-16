import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

/**
 * 确认框。**只用来挡不可撤销的动作**（删歌单、强制重刮、写文件）。
 *
 * 为什么做成 hook 而不是组件：调用处想要的是「等一下，用户点了什么」，不是
 * 「渲染一个弹层」。\`const ok = await confirm({...})\` 这种写法不可能忘记处理取消。
 *
 * 文案要求：把**后果**写清楚，不要只问「确定吗」。用户点「确定」之前应该已经知道
 * 会失去什么 —— 见 playlist 删除的文案。
 */
export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  /** 确认按钮文字。默认「确定」。 */
  confirmLabel?: string;
  /** 危险动作。目前只影响调用处的文案要求，按钮统一用强调色（没有第二个色可用）。 */
  danger?: boolean;
}

const ConfirmContext = createContext<(opts: ConfirmOptions) => Promise<boolean>>(async () => false);

export function useConfirm() {
  return useContext(ConfirmContext);
}

// resolve 单独放在 ref 里（见下），不塞进 state —— state 只负责「要不要显示」。
type Pending = ConfirmOptions;

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  // 用 ref 存 resolve：setState 是异步的，不能靠 state 里的回调
  const resolveRef = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback((opts: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve;
      setPending(opts);
    });
  }, []);

  const finish = useCallback((ok: boolean) => {
    resolveRef.current?.(ok);
    resolveRef.current = null;
    setPending(null);
  }, []);

  const value = useMemo(() => confirm, [confirm]);

  return (
    <ConfirmContext.Provider value={value}>
      {children}
      {pending && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center px-5">
          <div className="absolute inset-0 bg-scrim" onClick={() => finish(false)} />
          <div role="dialog" aria-modal="true" className="anim-overlay-in relative w-full max-w-[420px] rounded-xl bg-panel p-5 shadow-[0_24px_64px_#000c] ring-1 ring-white/10">
            <h2 className="text-lead font-medium">{pending.title}</h2>
            {pending.body && <div className="mt-2 text-nav leading-6 text-ink-3">{pending.body}</div>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => finish(false)}
                className="h-9 rounded-full px-4 text-nav text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => finish(true)}
                className="h-9 rounded-full bg-accent-strong px-4 text-nav font-medium text-canvas transition-colors hover:brightness-95"
              >
                {pending.confirmLabel ?? '确定'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}
