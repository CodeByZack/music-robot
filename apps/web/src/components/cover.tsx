import { useEffect, useState } from 'react';
import { api } from '@/lib/client.ts';

/**
 * 封面。库里**不是每首都内嵌封面** —— 实测 8 首里 5 首有、3 首没有，
 * 端点对没有的返回 404。所以必须有 \`onError\` 兜底，否则满屏破图。
 *
 * ⚠️ 走 \`<img src>\` 的裸 GET：后端媒体端点用 \`require_auth_media\`（认登录 cookie），
 * 所以这里带不了 Authorization 头也没关系。
 *
 * ## 占位不是一块灰
 *
 * 以前缺图就是一个 \`♪\`，几十张灰块排在一起像加载失败。现在占位用**渐变 + 首字**
 * （传 \`label\` 就取首字，不传就是 ♪）：看起来是「有意为之的封面」，而不是「没加载出来」。
 * 渐变由 id 决定，所以同一首歌永远是同一个颜色，刷一次不会变。
 */
export default function Cover({
  id,
  className = 'size-10',
  rounded = 'rounded-md',
  glyphClass = 'text-base',
  label,
}: {
  id: number;
  /** 尺寸相关的 class（宽高由调用处给）。 */
  className?: string;
  /** 圆角单独给 —— 因为要跟外层的 overflow 配合。 */
  rounded?: string;
  /** 占位字形的大小。 */
  glyphClass?: string;
  /** 占位用的文字（一般是专辑名 / 歌手名首字）。不给就用音符。 */
  label?: string;
}) {
  const [ok, setOk] = useState(true);
  // 换歌 / 换曲子时重置，否则下一首会沿用上一首的「破了」状态
  useEffect(() => setOk(true), [id]);

  // 由 id 派生色相：同一首歌颜色固定，不同歌之间又足够分散。
  const hue = (id * 47) % 360;
  const initial = (label ?? '').trim().charAt(0);

  return (
    <div className={`relative ${className} ${rounded} overflow-hidden bg-secondary`}>
      {ok ? (
        <img
          src={api.library.coverUrl(id)}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setOk(false)}
          className="size-full object-cover"
        />
      ) : (
        <span
          className={`grid size-full place-items-center font-medium text-white/85 ${glyphClass}`}
          style={{
            backgroundImage: `linear-gradient(145deg, hsl(${hue} 32% 32%), hsl(${(hue + 40) % 360} 30% 18%))`,
          }}
        >
          {initial || '♪'}
        </span>
      )}
    </div>
  );
}
