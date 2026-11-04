import type { ReactNode } from 'react';
import { api } from '@/lib/client.ts';
import Cover from '@/components/cover.tsx';

/**
 * 集合详情的头图区（专辑 / 歌手 / 歌单 / 收藏共用）。
 *
 * 为什么值得单独做：这是「点进去像另一个页面」的全部来源。列表页是平的，
 * 详情页先给 200px 封面 + 36px 标题 + 一层从封面取色的模糊背景，一进就知道「到头了」。
 *
 * 模糊背景的做法：把同一张封面拉到铺满、\`blur-3xl\`、压暗、再用渐变蒙版淡出到底色。
 * **不引入新 token** —— 用的还是设计文档里那套暗色渐变，只是从图片取色。
 */
export function CollectionHeader({
  kind,
  title,
  meta,
  actions,
  coverId,
  round,
  fallbackLabel,
}: {
  /** 类型小标签：ALBUM / ARTIST / PLAYLIST / FAVORITES。 */
  kind: string;
  title: ReactNode;
  /** 副行：歌手 · 年份 · 10 首 · 44 分钟 */
  meta?: ReactNode;
  actions?: ReactNode;
  /** 有封面就传歌曲 id；没有就渲染一个渐变色块。 */
  coverId?: number | null;
  /** 歌手用圆形。 */
  round?: boolean;
  fallbackLabel?: string;
}) {
  return (
    <div className="relative -mx-6 mb-2 px-6 pt-4 pb-6 max-[1024px]:-mx-5 max-[768px]:-mx-3.5">
      {/* 背景：封面放大模糊 + 压暗 + 向下淡出。没有封面就是一层纯渐变。 */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {coverId ? (
          <img
            src={api.library.coverUrl(coverId)}
            alt=""
            aria-hidden
            className="size-full scale-110 object-cover opacity-25 blur-2xl"
          />
        ) : (
          <div className="size-full bg-[radial-gradient(120%_120%_at_20%_0%,#3a2a4a_0%,transparent_60%)]" />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-[var(--color-app-bg,#141218)]" />
      </div>

      <div className="relative flex items-end gap-6 max-[760px]:gap-4">
        {coverId !== undefined &&
          (coverId ? (
            <Cover
              id={coverId}
              className="size-[200px] shrink-0 max-[900px]:size-[152px] max-[640px]:size-[112px]"
              rounded={round ? 'rounded-full' : 'rounded-xl'}
              glyphClass="text-[64px]"
              label={fallbackLabel}
            />
          ) : (
            <div
              className={[
                'grid size-[200px] shrink-0 place-items-center bg-gradient-to-br from-[#8f2f5a] to-[#3a1b2c] text-[64px] text-white/80 max-[900px]:size-[152px] max-[640px]:size-[112px]',
                round ? 'rounded-full' : 'rounded-xl',
              ].join(' ')}
            >
              ♥
            </div>
          ))}
        <div className="min-w-0 flex-1 pb-1">
          <div className="text-micro tracking-[.28em] text-ink-4 uppercase">{kind}</div>
          <h1 className="mt-1.5 text-[36px] leading-[1.15] font-semibold tracking-[-.5px] max-[900px]:text-2xl max-[640px]:text-xl">
            {title}
          </h1>
          {meta && <div className="mt-2 text-nav text-ink-3">{meta}</div>}
          {actions && <div className="mt-4 flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      </div>
    </div>
  );
}
