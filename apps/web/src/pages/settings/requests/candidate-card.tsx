import { api } from '@/lib/client.ts';
import { mmss } from '@/lib/format.ts';
import type { FetchCandidate, SongRequest } from '@music-robot/core';
import { Act } from '@/components/act.tsx';

/**
 * 待确认候选卡：试听 + 元数据 + 原始链接 + 三个动作。
 *
 * 从 requests-section 里拆出来的：那张卡有 70 行 JSX，和行本身的渲染是两件事。
 */
export function CandidateCard({
  candidate,
  req,
  busy,
  onApprove,
  onReject,
}: {
  candidate: FetchCandidate;
  /** 只用来兜底标题（候选可能没刮到） */
  req: SongRequest;
  busy: boolean;
  onApprove: (id: number) => void;
  onReject: (id: number) => void;
}) {
  return (
    <div className="mt-3 rounded-lg border border-border/60 bg-muted/60 p-3">
              <div className="flex items-start gap-3">
                <div className="h-14 w-14 shrink-0 overflow-hidden rounded-md bg-secondary">
                  <img
                    src={api.candidates.coverUrl(candidate.id)}
                    alt=""
                    className="h-full w-full object-cover"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.visibility = 'hidden';
                    }}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-base text-foreground">
                      {candidate.title ?? req.title}
                    </span>
                    <span className="shrink-0 rounded-md bg-secondary px-2 py-0.5 text-xs text-primary">
                      待确认
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-xs text-foreground/40">
                    {candidate.artist || '未知歌手'}
                    {candidate.album ? ` · ${candidate.album}` : ''}
                    {candidate.format ? ` · ${candidate.format}` : ''}
                    {candidate.bitrate_bps ? ` · ${Math.round(candidate.bitrate_bps / 1000)} kbps` : ''}
                    {candidate.duration_ms ? ` · ${mmss(candidate.duration_ms)}` : ''}
                    {` · 匹配 ${Math.round(candidate.score * 100)}%`}
                  </div>
                  <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs">
                    <span className="shrink-0 text-foreground/40">来自 {candidate.provider}</span>
                    {candidate.source_url && (
                      <a
                        href={candidate.source_url}
                        target="_blank"
                        rel="noreferrer"
                        title={candidate.source_url}
                        className="min-w-0 truncate text-primary underline decoration-dotted underline-offset-2 hover:brightness-110"
                      >
                        原始链接
                      </a>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 self-center">
                  <Act onClick={() => onReject(candidate.id)} disabled={busy}>
                    不要这条
                  </Act>
                  <a
                    href={'/candidates/' + candidate.id}
                    className="rounded-md px-3.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    详细确认
                  </a>
                  <Act onClick={() => onApprove(candidate.id)} disabled={busy} primary>
                    接受并入库
                  </Act>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-3">
                {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                <audio
                  className="h-9 min-w-0 flex-1"
                  controls
                  preload="none"
                  src={api.candidates.audioUrl(candidate.id)}
                />
              </div>
            </div>
  );
}
