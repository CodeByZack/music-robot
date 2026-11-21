import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { Toaster, useToastManager } from '@/components/ui/toast.tsx';

/**
 * 轻提示（shadcn 官方 Toast / Base UI）。
 *
 * 规则没变：**只报结果，不报过程**；2.6 秒自动消失；不拦截操作。
 * 对外仍是 `useToast()` 返回 (text) => void —— 调用处不用改。
 * 外观走官方组合：左侧状态图标 + 文案 + 右侧关闭按钮。
 */
const ToastContext = createContext<(text: string) => void>(() => {});

export function useToast() {
  return useContext(ToastContext);
}

/** 拿 manager 的一层：必须在 Toaster（Provider）内部才能用。 */
function Bridge({ children }: { children: ReactNode }) {
  const manager = useToastManager();

  const push = useCallback(
    (text: string) => {
      manager.add({ title: text, type: 'success', timeout: 2600 });
    },
    [manager],
  );

  const value = useMemo(() => push, [push]);

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <Toaster>
      <Bridge>{children}</Bridge>
    </Toaster>
  );
}
