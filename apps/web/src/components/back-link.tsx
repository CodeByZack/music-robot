import { useNavigate } from 'react-router';

/**
 * 详情页左上角的「返回」。
 *
 * 为什么不写死一条 `<Link to="/albums">返回专辑</Link>`：同一张专辑可以从**专辑索引、
 * 歌手页、首页「最近添加」、搜索结果**点进来，写死一个目标只对其中一条路是对的。
 *
 * 所以优先**退一步**：react-router 在 `history.state` 里记了 `idx`，> 0 就说明这一页
 * 是从应用内点进来的，退一步正好回到来的那个列表。直接粘 URL 打开时 `idx` 是 0，
 * 退一步会退到浏览器外面去 —— 这种情况才跳回固定的列表页兜底。
 */
export function BackLink({ fallback }: { fallback: string }) {
  const navigate = useNavigate();
  const canGoBack = (window.history.state?.idx ?? 0) > 0;

  return (
    <button
      type="button"
      onClick={() => (canGoBack ? navigate(-1) : navigate(fallback))}
      className="inline-flex h-8 items-center gap-1 rounded-md pr-2 text-nav text-ink-3 transition-colors hover:text-ink"
    >
      <svg
        className="ico-xs"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M10 3.5 5 8l5 4.5" />
      </svg>
      返回
    </button>
  );
}
