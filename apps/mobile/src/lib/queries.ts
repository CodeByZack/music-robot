import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/format';

/** 一次性读取：key 变 / reload 时重跑，保留上一次数据直到新数据回来。 */
export function useQuery<T>(key: string, fetcher: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    fetcherRef
      .current()
      .then((value) => {
        if (!alive) return;
        setData(value);
        setLoading(false);
      })
      .catch((e) => {
        if (!alive) return;
        setError(messageOf(e));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [key, tick]);

  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { data, loading, error, reload };
}

/**
 * 分页列表：第一页 + 追加。key 变化会清空重来。
 * fetchPage 的入参是 1-based 页码；每页大小由调用方自己带。
 */
export function usePaged<T>(
  key: string,
  fetchPage: (page: number) => Promise<{ items: T[]; total: number }>,
) {
  const [items, setItems] = useState<T[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const aliveRef = useRef(true);

  const run = useCallback(
    async (nextPage: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await fetchRef.current(nextPage);
        if (!aliveRef.current) return;
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setPage(nextPage);
        setTotal(res.total);
      } catch (e) {
        if (aliveRef.current) setError(messageOf(e));
      } finally {
        if (aliveRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    aliveRef.current = true;
    setItems([]);
    setPage(1);
    setTotal(0);
    void run(1, false);
    return () => {
      aliveRef.current = false;
    };
  }, [key, tick, run]);

  const loadMore = useCallback(() => {
    if (loading || loadingMore) return;
    if (items.length >= total) return;
    void run(page + 1, true);
  }, [items.length, loading, loadingMore, page, run, total]);

  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { items, total, page, loading, loadingMore, error, loadMore, reload };
}
