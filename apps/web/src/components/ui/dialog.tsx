import { useEffect, useRef, type ReactNode } from 'react';
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { XIcon } from 'lucide-react';

/**
 * 当前打开的模态框数量。
 *
 * ⚠️ **必须有调用方**（`useEscapeToClose`）：全屏浮层页也监听 Esc，而弹窗就开在
 * 那种页面里（设置页「点歌请求」分节的「点一首」）。两边的监听器都挂在 `document` 上，
 * `stopPropagation` 拦不住同一个 target 上的另一个监听器。
 *
 * 实测后果：在设置页里点「点一首」→ 按 Esc → 弹窗和**整个设置页**一起关掉。
 * 这个坑踩过两次，别再删。确认框（confirm）也要记一笔：它同样开在浮层页上。
 */
let openModals = 0;

/** 有没有模态框开着。Esc 的多个监听器靠它排优先级（弹窗优先）。 */
export function isDialogOpen(): boolean {
  return openModals > 0;
}

export function beginModal() {
  openModals += 1;
}

export function endModal() {
  openModals -= 1;
}

/** 打开期间给全局计数 +1（浮层页的 Esc 处理器靠它避让）。 */
export function useModalCount(active: boolean) {
  useEffect(() => {
    if (!active) return;
    beginModal();
    return endModal;
  }, [active]);
}

/**
 * 居中弹窗（点歌请求 / 插件上传 / 试跑…）。
 *
 * Base UI 的 Dialog 负责焦点陷阱、Esc、aria 与回到触发器；这里只保留我们的外观与
 * 行为约定：
 *   · 点遮罩关、Esc 关；
 *   · 打开时焦点先落在第一个输入框（`initialFocus`）；
 *   · 遮罩 z-index 高于全屏浮层页（z-60），设置页里也能弹。
 *
 * 面板用 `top-1/2 left-1/2 -translate` 居中，内容超高时 **面板内部滚动**
 * （`max-h` + `overflow-y-auto`），避免 flex 居中把顶部裁掉的经典坑。
 */
export function Dialog({
  title,
  onClose,
  children,
  width = 460,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** 面板最大宽度（px）。 */
  width?: number;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  useModalCount(true);

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-60 bg-black/70 backdrop-blur-[7px]" />
        <DialogPrimitive.Popup
          ref={panelRef}
          initialFocus={() => panelRef.current?.querySelector('input, textarea') ?? null}
          style={{ maxWidth: width }}
          className={[
            'anim-overlay-in fixed top-1/2 left-1/2 z-60 w-full -translate-x-1/2 -translate-y-1/2',
            'max-h-[calc(100vh-40px)] overflow-y-auto',
            'rounded-2xl border border-border bg-card shadow-2xl outline-none',
          ].join(' ')}
        >
          <div className="flex items-center gap-2 px-4 pt-4 pb-3">
            <DialogPrimitive.Title className="text-sm font-medium">{title}</DialogPrimitive.Title>
            <span className="flex-1" />
            <DialogPrimitive.Close
              aria-label={`关闭${title}`}
              className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <XIcon className="size-3.5" />
            </DialogPrimitive.Close>
          </div>
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
