import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Menu } from '@base-ui/react/menu';

/**
 * 下拉菜单（Base UI Menu）。
 *
 * 以前是手写的 fixed 定位 + portal + 自己算翻转；现在交给 Base UI：
 * 碰撞翻转、贴边对齐、Esc / 点外面关闭、方向键在菜单内移动、焦点归还，
 * 都由它负责。对外接口保持不变（items / header / align / triggerClass / wrapperClass）。
 *
 * 保留的两条约定：
 *   · trigger 的点击要 stopPropagation —— 表格行自己也有 onClick（点行 = 播放），
 *     不能让「打开菜单」顺带播放；
 *   · 面板 portal 到 body（Base UI 默认就 portal），不会被表格的 overflow 裁掉。
 */
export interface MenuItem {
  label: string;
  /** 右侧的次要说明（快捷键、后果）。 */
  hint?: string;
  /** 路由跳转（渲染成 Link，不做整页刷新）。与 onClick 二选一。 */
  to?: string;
  /** 异步也行。 */
  onClick?: () => void | Promise<void>;
  /** 危险动作 —— 用危险色标出来。 */
  danger?: boolean;
  disabled?: boolean;
}

/**
 * 菜单项的点击不再往上传。
 *
 * 面板虽然 portal 到 body，React 合成事件仍按组件树冒泡：曲目表每行都是
 * 「点行 = 播放」，所以点「编辑歌曲信息 / 添加到歌单 / 标记有问题」会顺带播起来。
 * trigger 早就 stopPropagation 了，这里补上菜单项这一半。
 */
function stopRowClick(e: React.MouseEvent) {
  e.stopPropagation();
}

export function MenuButton({
  items,
  title = '更多操作',
  header,
  align = 'right',
  triggerClass,
  wrapperClass,
  children,
}: {
  items: MenuItem[];
  title?: string;
  /** 面板顶部的一块自定义内容（比如用户信息）。 */
  header?: ReactNode;
  align?: 'left' | 'right';
  /** trigger 的额外 class（尺寸 / 圆角 / hover 底色）。 */
  triggerClass?: string;
  /** 外层容器的额外 class（侧栏里要整行撑满时传 w-full）。 */
  wrapperClass?: string;
  children: ReactNode;
}) {
  return (
    <Menu.Root>
    <div className={['relative inline-flex', wrapperClass ?? ''].join(' ')}>
      <Menu.Trigger
        title={title}
        onClick={(e) => e.stopPropagation()}
        className={[
          'inline-flex items-center justify-center transition-colors',
          'data-popup-open:bg-secondary data-popup-open:text-foreground',
          triggerClass ?? 'size-6 rounded-xs text-foreground/40 hover:bg-accent',
        ].join(' ')}
      >
        {children}
      </Menu.Trigger>

      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align={align === 'right' ? 'end' : 'start'} className="z-50 outline-none">
          <Menu.Popup className="w-max min-w-[120px] max-w-[280px] rounded-lg border border-border bg-card py-1 shadow-[0_10px_34px_rgba(0,0,0,.55)] outline-none">
            {header && <div className="border-b border-border/60 px-3 pt-2 pb-2.5">{header}</div>}

            {items.map((it, idx) => {
              const cls = [
                'flex w-full cursor-default items-center gap-3 px-3 py-2 text-left text-sm outline-none transition-colors',
                'data-highlighted:bg-accent',
                it.disabled ? 'cursor-not-allowed text-foreground/40' : '',
                !it.disabled && it.danger ? 'text-destructive' : !it.disabled ? 'text-foreground/70' : '',
              ].join(' ');
              const inner = (
                <>
                  <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{it.label}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {it.hint && <span className="text-xs text-foreground/40">{it.hint}</span>}
                  </span>
                </>
              );
              const key = `${it.label}-${idx}`;
              if (it.to) {
                return (
                  <Menu.LinkItem
                    key={key}
                    render={<Link to={it.to} onClick={stopRowClick} />}
                    onClick={stopRowClick}
                    className={cls}
                  >
                    {inner}
                  </Menu.LinkItem>
                );
              }
              return (
                <Menu.Item
                  key={key}
                  disabled={it.disabled}
                  onClick={(e) => {
                    // 面板 portal 到 body，但 React 的合成事件仍沿组件树冒泡 ——
                    // 表格行上有「点行 = 播放」，不拦住的话点「编辑歌曲信息」会先播起来。
                    stopRowClick(e);
                    void it.onClick?.();
                  }}
                  className={cls}
                >
                  {inner}
                </Menu.Item>
              );
            })}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </div>
    </Menu.Root>
  );
}
