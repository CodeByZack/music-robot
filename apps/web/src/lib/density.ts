import { useCallback, useEffect, useState } from 'react';

export type Density = 'cozy' | 'compact';

const KEY = 'music-robot.density';

/**
 * 列表密度偏好。**UI 偏好，不进 core**（core 不碰 localStorage）。
 *
 * 为什么默认宽松：紧凑档一屏能多装 50% 的歌，但每一行都贴着 —— 浏览时舒服，
 * 找特定的某一首时反而累。让人自己选，选择记住。
 */
export function useDensity(): [Density, () => void] {
  const [density, setDensity] = useState<Density>(() => {
    try {
      return localStorage.getItem(KEY) === 'compact' ? 'compact' : 'cozy';
    } catch {
      return 'cozy';
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(KEY, density);
    } catch {
      /* 存不了就存不了，下次回来还是宽松 */
    }
  }, [density]);

  const toggle = useCallback(() => {
    setDensity((d) => (d === 'cozy' ? 'compact' : 'cozy'));
  }, []);

  return [density, toggle];
}
