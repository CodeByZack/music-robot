import type { ReactNode } from 'react';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group.tsx';

/**
 * 分段选择（互斥选项）—— 官方 ToggleGroup。
 *
 * 对外接口保持不变（value / onChange / options / grow），
 * 选中态、圆角、hover、focus、aria 由组件库负责；轨道与间距用 ToggleGroup 的默认值。
 */
export function Segmented<T extends string | number>({
  value,
  onChange,
  options,
  grow = false,
  className = '',
}: {
  value: T;
  onChange: (next: T) => void;
  options: { value: T; label: ReactNode; disabled?: boolean }[];
  grow?: boolean;
  className?: string;
}) {
  return (
    <ToggleGroup
      value={[String(value)]}
      onValueChange={(next) => {
        const hit = options.find((o) => String(o.value) === next[0]);
        if (hit) onChange(hit.value);
      }}
      className={[grow ? 'w-full' : '', className].join(' ')}
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={String(o.value)}
          value={String(o.value)}
          disabled={o.disabled}
          className={grow ? 'flex-1' : ''}
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
