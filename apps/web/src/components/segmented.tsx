import type { ReactNode } from 'react';

/**
 * 分段选择（segmented control）：一组互斥选项，当前项是**内嵌的实心块**。
 *
 * 为什么需要它：定时扫描（关闭 / 15 分钟 / …）、用户角色（普通 / 管理员）、
 * 统计范围（7 天 / 30 天 / …）原来是三份各写各的实现，而且内边距只有 0.5（2px），
 * 选中块几乎填满整条轨道 —— 看上去就是「一个白按钮」，看不出它在被选中的那一条里
 * （用户 2026-11-16 的反馈）。
 *
 * 现在的做法：轨道 p-1（4px）+ 选项 h-7，选中块四周留出一圈轨道，
 * 「选中」这件事才读得出来。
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
  /** 撑满父容器（表单里的角色选择那种）。 */
  grow?: boolean;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      className={[
        'inline-flex shrink-0 items-center rounded-md bg-surface p-1',
        grow ? 'w-full' : '',
        className,
      ].join(' ')}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={[
              'h-7 rounded-sm px-3 text-note transition-colors',
              grow ? 'flex-1' : '',
              active
                ? 'bg-accent-strong font-medium text-canvas'
                : 'text-ink-3 hover:text-ink disabled:cursor-default',
            ].join(' ')}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
