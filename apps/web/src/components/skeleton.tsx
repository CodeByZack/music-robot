import { Skeleton as SkeletonPrimitive } from '@/components/ui/skeleton.tsx';

/**
 * 骨架屏。载入态先把版式占住，避免「塌下去再撑开」。
 *
 * 底色与闪动来自 shadcn 的 Skeleton（bg-muted + animate-pulse），
 * 这里只补一条：系统开了「减少动态效果」就不闪（motion-reduce）。
 * 行高与真表一致（56px），载入完成时不会跳。
 */
export function Skeleton({ className = '' }: { className?: string }) {
  return (
    <SkeletonPrimitive
      className={['rounded-md motion-reduce:animate-none', className].join(' ')}
    />
  );
}

/** 曲目表 / 列表的骨架。行高与真表一致（56px），载入完成时不会跳。 */
export function ListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="space-y-1" aria-hidden>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex h-14 items-center gap-3 px-3">
          <Skeleton className="size-10 shrink-0" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-[38%]" />
            <Skeleton className="h-3 w-[22%]" />
          </div>
          <Skeleton className="h-3 w-10 shrink-0" />
        </div>
      ))}
    </div>
  );
}

/** 网格骨架（专辑 / 歌手 / 歌单）。卡片尺寸与真网格一致。 */
export function GridSkeleton({ count = 12 }: { count?: number }) {
  return (
    <div
      className="grid gap-x-4 gap-y-6 [grid-template-columns:repeat(auto-fill,minmax(144px,1fr))]"
      aria-hidden
    >
      {Array.from({ length: count }).map((_, i) => (
        <div key={i}>
          <Skeleton className="aspect-square w-full rounded-lg" />
          <Skeleton className="mt-2.5 h-3.5 w-3/4" />
          <Skeleton className="mt-1.5 h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

/** 详情页骨架：头图 + 曲目表。 */
export function DetailSkeleton() {
  return (
    <div aria-hidden>
      <div className="flex items-end gap-6 py-2">
        <Skeleton className="size-[200px] shrink-0 rounded-xl max-[760px]:size-[140px]" />
        <div className="flex-1 space-y-3 pb-2">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-8 w-[52%]" />
          <Skeleton className="h-3.5 w-[34%]" />
          <div className="flex gap-2 pt-1">
            <Skeleton className="h-9 w-28 rounded-full" />
            <Skeleton className="h-9 w-24 rounded-full" />
          </div>
        </div>
      </div>
      <div className="mt-6">
        <ListSkeleton rows={6} />
      </div>
    </div>
  );
}
