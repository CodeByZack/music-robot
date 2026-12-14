import { useCallback, useEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/format';
import { getQueryCache, hydrateQueryCache, setQueryCache } from '@/lib/query-cache';

/** 一次性读取：key 变 / reload 时重跑，保留上一次数据直到新数据回来。 */
export function useQuery<T>(key: string, fetcher: () => Promise<T>) {
  const cached = getQueryCache<T>(key);
  const [data, setData] = useState<T | null>(cached ?? null);
  const [loading, setLoading] = useState(cached === undefined);
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    let alive = true;
    const stale = getQueryCache<T>(key);
    if (stale !== undefined) {
      setData(stale);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    setValidating(true);
    void hydrateQueryCache().then(() => {
      if (!alive) return;
      const hydrated = getQueryCache<T>(key);
      if (hydrated !== undefined) {
        setData(hydrated);
        setLoading(false);
      }
    });
    fetcherRef
      .current()
      .then((value) => {
        if (!alive) return;
        setData(value);
        setQueryCache(key, value);
        setLoading(false);
        setValidating(false);
      })
      .catch((e) => {
        if (!alive) return;
        setError(messageOf(e));
        setLoading(false);
        setValidating(false);
      });
    return () => {
      alive = false;
    };
  }, [key, tick]);

  const reload = useCallback(() => setTick((value) => value + 1), []);
  return { data, loading, validating, error, reload };
}

type PagedStore<T> = { items: T[]; total: number; page: number };

/**
 * 分页列表：第一页 + 追加。key 变化会清空重来。
 * fetchPage 的入参是 1-based 页码；每页大小由调用方自己带。
 */
export function usePaged<T>(
  key: string,
  fetchPage: (page: number) => Promise<{ items: T[]; total: number }>,
) {
  const cached = getQueryCache<PagedStore<T>>(key);
  const [items, setItems] = useState<T[]>(cached?.items ?? []);
  const [page, setPage] = useState(cached?.page ?? 1);
  const [total, setTotal] = useState(cached?.total ?? 0);
  const [loading, setLoading] = useState(cached === undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const itemsRef = useRef<T[]>(cached?.items ?? []);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const aliveRef = useRef(true);

  const run = useCallback(
    async (nextPage: number, append: boolean) => {
      if (append) setLoadingMore(true);
      else {
        if (getQueryCache(key) === undefined) setLoading(true);
        setError(null);
      }
      try {
        const res = await fetchRef.current(nextPage);
        if (!aliveRef.current) return;
        const nextItems = append ? [...itemsRef.current, ...res.items] : res.items;
        itemsRef.current = nextItems;
        setItems(nextItems);
        setPage(nextPage);
        setTotal(res.total);
        setQueryCache<PagedStore<T>>(key, { items: nextItems, total: res.total, page: nextPage });
      } catch (e) {
        if (aliveRef.current) setError(messageOf(e));
      } finally {
        if (aliveRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [key],
  );

  useEffect(() => {
    aliveRef.current = true;
    const stale = getQueryCache<PagedStore<T>>(key);
    if (stale) {
      itemsRef.current = stale.items;
      setItems(stale.items);
      setPage(stale.page);
      setTotal(stale.total);
      setLoading(false);
    } else {
      itemsRef.current = [];
      setItems([]);
      setPage(1);
      setTotal(0);
      setLoading(true);
    }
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
