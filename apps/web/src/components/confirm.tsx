import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertDialog as AlertDialogPrimitive } from '@base-ui/react/alert-dialog';
import { useModalCount } from './dialog.tsx';
import { Button } from './button.tsx';

/**
 * 确认框。**只用来挡不可撤销的动作**（删歌单、强制重刮、写文件）。
 *
 * hook 形态：调用处要的是「等一下，用户点了什么」——
 * `const ok = await confirm({...})` 不可能忘记处理取消。
 *
 * 文案要求：把**后果**写清楚，不要只问「确定吗」。
 *
 * 实现：Base UI AlertDialog（焦点陷阱 / Esc / aria 由它负责）。
 * 遮罩 z-70，压在普通弹窗（z-60）之上；打开期间同样计入 modal 计数，
 * 否则在全屏浮层页里按 Esc 会连页面一起关。
 */
export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
}

const ConfirmContext = createContext<(opts: ConfirmOptions) => Promise<boolean>>(async () => false);

export function useConfirm() {
  return useContext(ConfirmContext);
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<ConfirmOptions | null>(null);
  const resolveRef = useRef<((ok: boolean) => void) | null>(null);
  useModalCount(!!pending);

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
      <AlertDialogPrimitive.Root
        open={!!pending}
        onOpenChange={(next) => {
          if (!next) finish(false);
        }}
      >
        <AlertDialogPrimitive.Portal>
          <AlertDialogPrimitive.Backdrop
            className="fixed inset-0 z-70 bg-black/70"
            onClick={() => finish(false)}
          />
          <AlertDialogPrimitive.Popup
            className="anim-overlay-in fixed top-1/2 left-1/2 z-70 w-full max-w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-card p-5 shadow-xl outline-none"
          >
            <AlertDialogPrimitive.Title className="text-base font-medium">
              {pending?.title}
            </AlertDialogPrimitive.Title>
            {pending?.body && (
              <AlertDialogPrimitive.Description className="mt-2 text-sm leading-6 text-muted-foreground">
                {pending.body}
              </AlertDialogPrimitive.Description>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => finish(false)}>
                取消
              </Button>
              <Button variant="primary" onClick={() => finish(true)}>
                {pending?.confirmLabel ?? '确定'}
              </Button>
            </div>
          </AlertDialogPrimitive.Popup>
        </AlertDialogPrimitive.Portal>
      </AlertDialogPrimitive.Root>
    </ConfirmContext.Provider>
  );
}
