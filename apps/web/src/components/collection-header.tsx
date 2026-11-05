import type { ReactNode } from 'react';
import { api } from '@/lib/client.ts';
import { BackLink } from '@/components/back-link.tsx';
import Cover from '@/components/cover.tsx';

/**
 * 集合详情的头部（专辑 / 歌手 / 歌单 / 收藏共用）。
 *
 * 版式照参考图：**左边一张 240px 封面，标题压在封面下沿**（半透明黑底渐变），
 * 右边是「类型小标签 / 大标题 / 副行 / 操作行」。
 *
 * 为什么标题要压一份在封面上：大图 + 图上文字是唱片封面的语言，一眼就知道「这是这张专辑」。
 * 右边再写一遍看起来重复，但那正是实体封面的样子（参考图也这么做），而且右边那份
 * 是**可选中的文本**（能复制、能被读屏），图上那份只是视觉。
 *
 * 背景不再是整块模糊图：参考图是干净的深底，模糊图在长曲目列表下面会显得脏。
 * 只保留封面本身的圆角阴影。
 */
export function CollectionHeader({
  title,
  subtitle,
  meta,
  actions,
  coverId,
  fallbackLabel,
  titleOnCover = true,
  backTo,
}: {
  title: ReactNode;
  /** 图上压的那一行小字（通常是歌手 / 副标题）。 */
  subtitle?: ReactNode;
  /** 副行：2023 · 独立民谣 · 10 首 · 41:32 */
  meta?: ReactNode;
  actions?: ReactNode;
  /** 有封面就传歌曲 id；传 null 显示渐变色块。 */
  coverId?: number | null;
  /**
   * 标题要不要再压一份在封面下沿（默认要）。
   *
   * 专辑 / 歌单的封面**就是这件东西自己**，压字是唱片封面的语言；
   * 歌手页那张图是借来的（他某张专辑的封面），把**歌手名**盖在别人的专辑封面上
   * 说不通，而且标题就在右边 32px 那儿写着。所以歌手页传 false。
   */
  titleOnCover?: boolean;
  /**
   * 传了就在左上角显示「返回」，值是**没有应用内历史时的兜底落点**
   * （专辑 → `/albums`、歌手 → `/artists`、歌单 → `/playlists`）。
   * 有历史时退一步，见 [BackLink]。
   */
  backTo?: string;
  fallbackLabel?: string;
}) {
  return (
    <>
      {backTo && <BackLink fallback={backTo} />}
      {/* 有「返回」时它占一行，封面自然下移；没有时用 pt-4，让封面顶部和列表页的
          页面标题顶部对齐（84px）—— 否则收藏页会比其它页高 8px，切页时会「跳一下」。 */}
      <div
        className={[
          'flex flex-wrap items-start gap-6 pb-7 max-[760px]:gap-4',
          backTo ? 'pt-2' : 'pt-4',
        ].join(' ')}
      >
      <div className="relative shrink-0">
        {coverId !== undefined ? (
          coverId ? (
            <Cover
              id={coverId}
              className="size-[240px] max-[900px]:size-[180px] max-[640px]:size-[132px]"
              rounded="rounded-xl"
              glyphClass="text-[64px]"
              label={fallbackLabel}
            />
          ) : (
            <div className="grid size-[240px] place-items-center rounded-xl bg-gradient-to-br from-[#8f2f5a] to-[#33131f] text-[64px] text-white/80 max-[900px]:size-[180px] max-[640px]:size-[132px]">
              ♥
            </div>
          )
        ) : null}
        {/* 图上压字：只在有封面时出现（没有封面就别把字压在色块上） */}
        {coverId && titleOnCover && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 rounded-b-xl bg-gradient-to-t from-black/75 to-transparent px-4 pt-8 pb-3">
            <div className="truncate text-lead font-medium text-white">{title}</div>
            {subtitle && <div className="truncate text-cap text-white/60">{subtitle}</div>}
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1 pb-1">
        <h1 className="text-2xl leading-8 font-semibold tracking-[-.2px] max-[640px]:text-xl">
          {title}
        </h1>
        {subtitle && <div className="mt-1.5 text-nav text-ink-2">{subtitle}</div>}
        {meta && <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-nav text-ink-3">{meta}</div>}
        {actions && <div className="mt-5 flex flex-wrap items-center gap-2.5">{actions}</div>}
      </div>
      </div>
    </>
  );
}

/** 集合头部的「播放」「随机播放」一对按钮（参考图的两种主次）。 */
export function CoverArtSrc(coverId: number) {
  return api.library.coverUrl(coverId);
}
