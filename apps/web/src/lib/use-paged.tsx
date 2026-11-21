import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { Button } from '@/components/button.tsx';

/** 后端分页响应的公共形状（`paginated_json` 那一套）。 */
export interface PagedPage<T> {
  items: T[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 分页列表 + 「滚到底部继续加载」。
 *
 * 2026-11-06：曲库原来是**唯一**会翻页的列表（还是靠一颗「加载更多」按钮），
 * 专辑 / 歌手 / 搜索都是一次抓 200 条然后假装那就是全部 —— 库大一点就看不到头。
 * 现在四个列表共用这一份：**首屏拉第 1 页，之后由 `<LoadMore>` 观察到底部自动追加**。
 *
 * 三个约束（都是踩过的）：
 *   1. `fetchPage` **不进依赖** —— 调用方几乎总是内联箭头函数，每次渲染都是新的，
 *      放进依赖就是死循环。用 ref 存最新的那份，依赖只认真实的入参（`deps`）。
 *   2. 用 **ref 挡并发**：IntersectionObserver 在元素还可见时会连续触发，
 *      不挡的话一次滚动能打出三四个重复请求。
 *   3. 换 `deps`（换排序 / 换关键词）时**不清空**，先把上一份内容留着。
 *      以前是「先清空再拉」，结果每次切筛选都闪出一屏骨架（用户 2026-11-21 反馈）。
 *      留旧内容 + 后台重取，40ms 内就悄悄换掉了。
 *
 * 另外带一个**按路由 + deps 记忆**的列表缓存：从设置页 / 详情页返回时，
 * 页面虽然重挂了，第一帧就能把上次的内容画出来，不用再走一遍骨架。
 */
const listCache = new Map<string, { items: unknown[]; total: number }>();
const CACHE_LIMIT = 8;

/** 退出登录时清掉 —— 上一个人看过的列表不该让下一个人第一帧就瞥见。 */
export function clearListCache(): void {
  listCache.clear();
}
export function usePagedList<T>(
  fetchPage: (page: number) => Promise<PagedPage<T>>,
  deps: unknown[] = [],
) {
  const { pathname } = useLocation();
  /** 缓存键 = 页面路径 + 入参（排序 / 关键词 / 分节…），值相同就认。 */
  const key = pathname + '|' + JSON.stringify(deps);
  const cached = listCache.get(key);

  const [items, setItems] = useState<T[]>(() => (cached?.items as T[] | undefined) ?? []);
  const [total, setTotal] = useState(() => cached?.total ?? 0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const busy = useRef(false);
  const pageRef = useRef(1);

  useEffect(() => {
    let alive = true;
    busy.current = true;
    pageRef.current = 1;
    setLoading(true);
    setError(null);
    // 命中缓存就把上次的内容先摆上（= 返回页面时不闪）；没命中就留着当前内容，
    // 总比清空后闪一屏骨架强。
    const hit = listCache.get(key);
    if (hit) {
      setItems(hit.items as T[]);
      setTotal(hit.total);
    }
    fetchRef
      .current(1)
      .then((res) => {
        if (!alive) return;
        listCache.set(key, { items: res.items, total: res.total });
        if (listCache.size > CACHE_LIMIT) {
          const oldest = listCache.keys().next().value;
          if (oldest !== undefined) listCache.delete(oldest);
        }
        setItems(res.items);
        setTotal(res.total);
      })
      .catch((e) => {
        if (alive) setError(messageOf(e));
      })
      .finally(() => {
        if (!alive) return;
        setLoading(false);
        busy.current = false;
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey, key]);

  const loadMore = useCallback(() => {
    if (busy.current) return;
    const next = pageRef.current + 1;
    busy.current = true;
    setLoadingMore(true);
    fetchRef
      .current(next)
      .then((res) => {
        pageRef.current = next;
        setItems((prev) => [...prev, ...res.items]);
        setTotal(res.total);
      })
      .catch((e) => setError(messageOf(e)))
      .finally(() => {
        busy.current = false;
        setLoadingMore(false);
      });
  }, []);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  return {
    items,
    total,
    loading,
    /** 手上一条都没有才是「第一次加载」——骨架只看它，见 use-async.tsx 的注释。 */
    initialLoading: loading && items.length === 0,
    loadingMore,
    error,
    hasMore: items.length < total,
    loadMore,
    reload,
  };
}

/**
 * 「滚到底部继续加载」的哨兵 + 兜底按钮。
 *
 * 观察点放在按钮本身：`rootMargin` 提前 500px 触发，用户还没真的贴到底就开始拉，
 * 感觉才是「无缝」的。**按钮保留**是因为它同时解决了三件事 —— 触屏惯性滚动不触发
 * observer 时的兜底、键盘可聚焦、以及「到底还有多少」这句话有地方写。
 */
export function LoadMore({
  hasMore,
  loading,
  remaining,
  onLoad,
}: {
  hasMore: boolean;
  loading: boolean;
  remaining: number;
  onLoad: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const cb = useRef(onLoad);
  cb.current = onLoad;

  useEffect(() => {
    const el = ref.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) cb.current();
      },
      { rootMargin: '500px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore]);

  if (!hasMore) return null;

  return (
    <div ref={ref} className="mt-6 flex justify-center pb-2">
      <Button type="button" onClick={onLoad} disabled={loading} variant="secondary">
        {loading ? '加载中…' : `加载更多（还有 ${remaining} 项）`}
      </Button>
    </div>
  );
}
