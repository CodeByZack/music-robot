import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Button as UIButton } from '@/components/ui/button.tsx';

/**
 * 全站按钮 —— 外观直接交给 shadcn 的 Button，这里只做语义映射。
 *
 * 为什么保留这一层：调用处写的是「这段是主操作 / 次操作 / 危险」，
 * 不是「bg-primary hover:bg-primary/80」。映射关系集中在这里，换主题/换组件库只改这一张表。
 *
 * 以前的 h-8/h-9、rounded-md、text-xs 等自定义尺寸与颜色全部删掉 ——
 * 高度、圆角、hover、focus 环、禁用态都由组件库的 variant/size 决定。
 */
type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'icon' | 'icon-sm' | 'icon-xs';

const VARIANTS = {
  primary: 'default',
  secondary: 'outline',
  ghost: 'ghost',
  danger: 'destructive',
} as const;

const SIZES = {
  sm: 'sm',
  md: 'default',
  icon: 'icon',
  'icon-sm': 'icon-sm',
  'icon-xs': 'icon-xs',
} as const;

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  children: ReactNode;
}) {
  return (
    <UIButton
      type="button"
      variant={VARIANTS[variant]}
      size={SIZES[size]}
      className={className}
      {...rest}
    >
      {children}
    </UIButton>
  );
}
