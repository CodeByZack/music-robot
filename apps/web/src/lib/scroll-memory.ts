import { useLayoutEffect, useEffect, type RefObject } from 'react';
import { useLocation, useNavigationType } from 'react-router';

/**
 * 记住每一页的滚动位置，**后退 / 前进**回来时回到原处。
 *
 * 为什么不能用 react-router 的 `<ScrollRestoration />`：它记的是 `window` 的滚动，
 * 而这个应用的滚动发生在 `Page` 那个 `overflow-auto` 的 div 上（每个页面一个，
 * 切换页面就换了一个元素）。所以得自己按 `location.key` 存。
 *
 * 三个要点：
 * 1. **只在 POP 时恢复**。点链接进来（PUSH）应该从顶部开始，那是「新的一页」；
 *    只有后退 / 前进才是「回到刚才那一眼」。
 * 2. **数据是异步的**：恢复时列表往往还在骨架屏（内容比目标位置矮），
 *    `scrollTop = 900` 会被浏览器夹成 0。所以挂一个 ResizeObserver 在内容上，
 *    等它长到足够高再补一次 —— 不是死循环，也不是固定延时。
 * 3. 位置存在**模块级 Map** 里：目标页面要记的位置在组件卸载时就该记下，
 *    组件自己活不到那时候。
 */

/** location.key → 滚动位置。只在本会话内有意义，刷新即弃。 */
const positions = new Map<string, number>();

export function useScrollMemory(ref: RefObject<HTMLElement | null>) {
  const location = useLocation();
  const navType = useNavigationType();

  // ① 记录：滚动时存，连续滚动用 rAF 合并成每帧一次
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        positions.set(location.key, el.scrollTop);
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [location.key, ref]);

  // ② 恢复：只在后退 / 前进时，且要等内容撑开（见文件头第 2 点）
  useLayoutEffect(() => {
    if (navType !== 'POP') return;
    const target = positions.get(location.key) ?? 0;
    const el = ref.current;
    if (!el || target <= 0) return;

    let done = false;
    const tryRestore = () => {
      if (done) return;
      el.scrollTop = target;
      // 内容还不够高时浏览器会把它夹到最大值 —— 差值大就说明还没恢复成功
      if (Math.abs(el.scrollTop - target) <= 1) done = true;
    };
    tryRestore();

    const inner = el.firstElementChild;
    if (done || !inner) return;
    const observer = new ResizeObserver(tryRestore);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [location.key, navType, ref]);
}
