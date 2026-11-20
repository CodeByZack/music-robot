import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

/**
 * 轻提示。
 *
 * 为什么要有：现在每个写操作的结果都靠**页面里塞一行提示文字**（有的在顶部、有的在底部），
 * 用户点完「加入歌单」如果那行字在屏幕外，就会以为没生效。
 *
 * 规则：**只报结果，不报过程**；2.6 秒自己消失；不拦截任何操作（不是弹窗）。
 * 失败仍然留在页面里（错要看得见、能复制），这里只放「成功了」这种一闪而过的信息。
 */
interface ToastItem {
  id: number;
  text: string;
}

const ToastContext = createContext<(text: string) => void>(() => {});

/** \`toast('已加入歌单')\`。没有 Provider 时静默失效（不该因为少一层 Provider 就崩）。 */
export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const push = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev, { id, text }]);
    window.setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id));
    }, 2200);
  }, []);

  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* 2026-11-19 组件切片：底部居中、暖白胶囊、深色字。
          位置避开发浮播放条（18 + 96 + 22）；手机上按播放条高度递减。
          pointer-events-none：不挡住任何点击。 */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[110px] z-[70] flex flex-col items-center gap-2 px-4 max-[900px]:bottom-[102px]">
        {items.map((t) => (
          <div
            key={t.id}
            className="anim-toast rounded-full bg-accent-strong px-4 py-2.5 text-nav font-medium text-canvas shadow-[0_12px_32px_-10px_#000b]"
          >
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}