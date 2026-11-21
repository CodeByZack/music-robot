import { Switch } from '@/components/ui/switch.tsx';

/**
 * 开关 —— 外观直接交给 shadcn 的 Switch（Base UI），这里只保留业务口径：
 * 受控 checked/onChange、无障碍名字、以及「整行可点时别冒泡」。
 *
 * 以前那套 40×23 轨道 + 17px 滑块的尺寸与配色已删掉。
 */
export function Toggle({
  checked,
  onChange,
  disabled,
  label,
  title,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
  title?: string;
}) {
  return (
    <Switch
      checked={checked}
      onCheckedChange={(next) => onChange(Boolean(next))}
      disabled={disabled}
      aria-label={label}
      title={title}
      onClick={(e) => e.stopPropagation()}
    />
  );
}
