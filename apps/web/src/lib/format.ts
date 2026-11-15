/** 毫秒 → 4:59。全站只留这一份（以前三个文件各写了一遍）。 */
export function mmss(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '--:--';
  const total = Math.max(0, Math.round(ms / 1000));
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}