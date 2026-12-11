import { useEffect, useState, type ReactNode } from 'react';
import { messageOf } from '@/lib/session.tsx';

export interface AsyncState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  /**
   * **第一次**加载（手上还没有任何数据）。
   *
   * 界面上的骨架/「读取中…」只能用它，不能用 `loading` —— 换筛选条件时
   * `loading` 会变成 true，用 `loading` 就会把已经显示出来的内容换成一屏骨架
   * （用户 2026-11-21 反馈「点按钮页面老是闪一下」）。
   */
  initialLoading: boolean;
  /** 手动重取（比如写完设置后刷新）。 */
  reload: () => void;
}

/**
 * 一次性取数 + 错误归一。
 *
 * 抽出来是因为**每个页面都要这套**（loading / error / 中文文案 / 卸载后不 setState），
 * 抄五遍迟早有一处忘记处理卸载。
 *
 * `deps` 变化会重取；`fn` 请在调用处用 useCallback 固定，否则会无限循环。
 *
 * ## 缓存（2026-12-11）
 *
 * 传了 `cacheKey` 就**跨挂载**复用上一次的结果 —— 用户反馈：「从首页点进播放页，
 * 再返回时首页所有图片都会刷一下」。原因是重新挂载时 `data` 回到 `null`，先渲染
 * 一屏骨架再把封面全部挂回来，视觉上就是闪一下。
 *
 * 给这类「纯读、切走频繁」的页面一个键（如 `home:recent`），回来第一帧就是上次
 * 的内容，后台照常静默重取。**只缓存成功的结果**；键由调用处拼，别写死。
 */
const RESULT_CACHE = new Map<string, unknown>();

export function useAsync<T>(
  fn: () => Promise<T>,
  deps: unknown[] = [],
  /** 给了就参与缓存：命中时首帧直接用缓存值（不显示骨架），随后照常重取。 */
  cacheKey?: string,
): AsyncState<T> {
  const [data, setData] = useState<T | null>(() =>
    cacheKey ? ((RESULT_CACHE.get(cacheKey) as T | undefined) ?? null) : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    fn()
      .then((v) => {
        if (!alive) return;
        if (cacheKey) RESULT_CACHE.set(cacheKey, v);
        setData(v);
      })
      .catch((e) => {
        if (alive) setError(messageOf(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // fn 由调用处 useCallback 固定；deps 是它真正的依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  return {
    data,
    error,
    loading,
    initialLoading: loading && data === null,
    reload: () => setNonce((n) => n + 1),
  };
}

/** 页面通用的「读了但没读成」提示。 */
export function ErrorNote({ message, hint }: { message: string; hint?: ReactNode }) {
  return (
    <div className="rounded-lg bg-secondary p-5 text-sm text-foreground/70">
      {message}
      {hint && <div className="mt-2 text-xs text-foreground/40">{hint}</div>}
    </div>
  );
}

/** 正在读。别用 spinner —— 一行字够了，也不会因为抽搐让人分心。 */
export function LoadingNote() {
  return <p className="py-6 text-sm text-foreground/40">读取中…</p>;
}
