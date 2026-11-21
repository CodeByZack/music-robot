import { useCallback, useEffect, useRef, useState } from 'react';
import type { PluginPreview } from '@music-robot/core';
import { Button } from '@/components/button.tsx';
import { Dialog } from '@/components/dialog.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Textarea } from '@/components/ui/textarea.tsx';

/**
 * 添加插件（2026-11-17；2026-11-20 去掉「解析并预览」这步）。
 *
 * 交互原则：**选中文件就开始解析，结果直接摆出来** —— 不再让用户点一次按钮才看到
 * 自己要装的是什么。粘贴代码同理：停手 700ms 自动解析。
 *
 * 解析（validate）只读，不落盘；确认路径上唯一的写操作是最后的「安装」。
 *
 * 2026-11-20：支持**传整个文件夹**（provider 插件要带 bin/ 时就靠它）。
 * 浏览器逐个文件 PUT 到服务端草稿目录，确认后服务端整体 rename 成
 * <kind>/<id>/ —— 不用 zip、不引解压依赖，34 MB 的二进制也能传。
 */
export function AddPluginDialog({
  kind = 'scraper',
  onClose,
  onDone,
}: {
  /**
   * 从哪一栏打开的：决定标题，以及**要不要给「选文件夹」**。
   * 刮削插件目前只支持单文件；provider 两种都支持（yt-dlp 要带 bin/）。
   */
  kind?: 'scraper' | 'provider';
  /** 关掉弹窗（取消 / 装完） */
  onClose: () => void;
  /** 装成功后让调用方重拉清单 */
  onDone: () => void;
}) {
  const [content, setContent] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);

  const [preview, setPreview] = useState<PluginPreview | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState<'validate' | 'install' | 'folder' | null>(null);
  /** 目录上传的草稿 id（服务端会话）；安装成功或取消时清掉 */
  const [draftId, setDraftId] = useState<string | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [uploadLabel, setUploadLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  /** 粘贴后的自动解析定时器（停手才发请求，避免每敲一个字打一次） */
  const timer = useRef<number | null>(null);
  /** 草稿 id 的 ref：组件卸载时（点遮罩 / Esc）也要把服务端草稿删掉 */
  const draftRef = useRef<string | null>(null);

  useEffect(() => {
    draftRef.current = draftId;
  }, [draftId]);

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      // 没装完就关掉：把服务端草稿清掉，别留半截目录
      if (draftRef.current) void api.plugins.draftDiscard(draftRef.current).catch(() => {});
    };
  }, []);

  const runValidate = useCallback(async (text: string, file: string | null) => {
      if (text.trim() === '') {
        setPreview(null);
        setError(null);
        return;
      }
      setBusy('validate');
      setError(null);
      try {
        const r = await api.plugins.validate({ content: text, file: file ?? undefined });
        setPreview(r.plugin);
        setOverwrite(!r.plugin.exists);
      } catch (e) {
        // 保留已有预览：解析出错时不该把用户打回选文件那一步
        setError(messageOf(e));
      } finally {
        setBusy(null);
      }
    }, []);

  function schedule(text: string, file: string | null, ms: number) {
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (text.trim() === '') {
      setError(null);
      setPreview(null);
      return;
    }
    timer.current = window.setTimeout(() => {
      void runValidate(text, file);
    }, ms);
  }

  async function pickFile(f: File | null) {
    if (!f) return;
    setError(null);
    try {
      const text = await f.text();
      setContent(text);
      setFileName(f.name);
      await runValidate(text, f.name);
    } catch (e) {
      setError(messageOf(e));
    }
  }

  /**
   * 上传整个文件夹（webkitdirectory）。
   *
   * 先建草稿 → 逐个文件 PUT（大二进制也能传）→ 解析 → 交给同一套预览/安装界面。
   * 任一步失败就把草稿删掉，别在服务端留半截目录。
   */
  async function pickFolder(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    setError(null);
    setPreview(null);
    setBusy('folder');
    setUploadLabel('');
    const root = files[0]?.webkitRelativePath.split('/')[0] ?? '';
    setFolderName(root);
    let draft: string | null = null;
    try {
      draft = (await api.plugins.draftCreate()).draft;
      setDraftId(draft);
      for (const [i, file] of files.entries()) {
        const rel = file.webkitRelativePath.split('/').slice(1).join('/');
        if (!rel) continue;
        setUploadLabel(`${i + 1}/${files.length} · ${rel}`);
        await api.plugins.draftFile(draft, rel, file);
      }
      const r = await api.plugins.draftPreview(draft);
      setPreview(r.plugin);
      setOverwrite(!r.plugin.exists);
    } catch (e) {
      if (draft) void api.plugins.draftDiscard(draft).catch(() => {});
      setDraftId(null);
      setFolderName(null);
      setError(messageOf(e));
    } finally {
      setBusy(null);
      setUploadLabel('');
    }
  }

  async function doInstall() {
    setBusy('install');
    setError(null);
    try {
      if (draftId) {
        const r = await api.plugins.draftInstall(draftId, overwrite);
        toast(`已安装 ${r.installed}`);
        setDraftId(null);
      } else {
        const r = await api.plugins.install({
          content,
          file: fileName ?? undefined,
          overwrite,
        });
        toast(`已安装 ${r.installed}`);
      }
      onDone();
      onClose();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  /** 关掉弹窗：有草稿就先删掉（服务端不留半截目录）。 */
  function close() {
    if (draftId) void api.plugins.draftDiscard(draftId).catch(() => {});
    onClose();
  }

  function reset() {
    if (draftId) void api.plugins.draftDiscard(draftId).catch(() => {});
    setDraftId(null);
    setFolderName(null);
    setContent('');
    setFileName(null);
    setPreview(null);
    setOverwrite(false);
    setError(null);
  }

  return (
    <Dialog title={kind === 'provider' ? '添加下载源插件' : '添加刮削插件'} onClose={close} width={560}>
      <div className="space-y-4 px-4 pb-4">
        {!preview ? (
          <>
            <label className="flex h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border text-xs text-muted-foreground transition-colors hover:border-ring/60 hover:text-foreground/70">
              <span>{fileName ? `已选择 ${fileName}` : '拖动插件文件到这里，或点击选择'}</span>
              <span className="text-foreground/40">.js / .py / .sh · 不超过 2 MB · 选中即解析</span>
              <input
                type="file"
                accept=".js,.py,.sh"
                className="hidden"
                onChange={(e) => void pickFile(e.target.files?.[0] ?? null)}
              />
            </label>

            {/* 目录形式插件（要带 bin/ 的，比如 yt-dlp）：只有下载源这一栏需要 */}
            {kind === 'provider' && (
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground transition-colors hover:border-ring/60 hover:text-foreground/70">
              <span className="min-w-0">
                或者选整个插件文件夹
                <span className="ml-2 text-foreground/40">
                  {folderName ? folderName : '带 bin/ 等附属文件时用这个 · 最大 128 MB'}
                </span>
              </span>
              <span className="shrink-0 rounded-md border border-border px-2 py-1 text-foreground/70">
                选择文件夹
              </span>
              <input
                type="file"
                multiple
                className="hidden"
                ref={(el) => {
                  el?.setAttribute('webkitdirectory', '');
                }}
                onChange={(e) => void pickFolder(e.target.files)}
              />
            </label>
            )}

            <div className="flex items-center gap-3">
              <span className="h-px flex-1 bg-border/60" />
              <span className="text-xs text-foreground/40">或者直接粘贴代码</span>
              <span className="h-px flex-1 bg-border/60" />
            </div>

            <Textarea
              value={content}
              onChange={(e) => {
                const v = e.target.value;
                setContent(v);
                setFileName(null);
                setPreview(null);
                schedule(v, null, 700);
              }}
              spellCheck={false}
              placeholder={'#!/usr/bin/env node\n// @music-robot\n// {"name":"my-source","kind":"scraper","protocol":1}\n// @end'}
              className="h-40 w-full resize-none font-mono text-xs"
            />
          </>
        ) : (
          <div className="space-y-3">
            <p className="rounded-md bg-destructive-ink/10 px-3 py-2 text-sm font-semibold text-destructive">
              插件会以服务进程权限执行代码，只装你信任的来源。
            </p>
            <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-2 text-sm">
              <dt className="text-foreground/40">名称</dt>
              <dd className="text-foreground">{preview.name}</dd>
              <dt className="text-foreground/40">类型</dt>
              <dd className="text-foreground">
                {preview.kind === 'scraper' ? '刮削插件' : preview.kind === 'provider' ? '下载源插件' : 'MV 源插件'}
              </dd>
              <dt className="text-foreground/40">协议</dt>
              <dd className="text-foreground tabular-nums">{preview.protocol}</dd>
              <dt className="text-foreground/40">能力</dt>
              <dd className="text-foreground/70">{preview.capabilities.join(' · ') || '未声明'}</dd>
              <dt className="text-foreground/40">超时</dt>
              <dd className="text-foreground/70 tabular-nums">
                {Math.round(preview.timeout_ms / 1000)}s · 并发 {preview.max_concurrency}
              </dd>
              <dt className="text-foreground/40">文件</dt>
              <dd className="font-mono text-foreground/70">
                {preview.dest}（{(preview.bytes / 1024).toFixed(1)} KB）
              </dd>
            </dl>

            {preview.kind !== kind && (
              <p className="text-xs text-muted-foreground">
                这是{preview.kind === 'provider' ? '下载源' : '刮削'}插件，装完会出现在「
                {preview.kind === 'provider' ? '歌曲请求' : '刮削管理'}」那一栏。
              </p>
            )}

            {preview.exists && (
              <label className="flex items-start gap-2 rounded-md border border-border bg-secondary px-3 py-2 text-xs text-foreground/70">
                <Checkbox
                  checked={overwrite}
                  onCheckedChange={(v) => setOverwrite(Boolean(v))}
                  className="mt-0.5"
                />
                <span>目录里已有同名文件，勾选表示替换它（旧文件会被覆盖）</span>
              </label>
            )}

          </div>
        )}

        {error && <p className="rounded-md bg-secondary px-3 py-2 text-xs text-destructive">{error}</p>}
        {!preview && busy === 'validate' && (
          <p className="text-xs text-foreground/40">解析中…</p>
        )}
        {busy === 'folder' && (
          <p className="text-xs text-muted-foreground">上传中 {uploadLabel}</p>
        )}

        <div className="flex items-center gap-2 pt-1">
          {preview ? (
            <>
              <Button variant="ghost" onClick={reset} disabled={busy !== null}>
                换一个文件
              </Button>
              <span className="flex-1" />
              <Button variant="secondary" onClick={close} disabled={busy !== null}>
                取消
              </Button>
              <Button
                onClick={() => void doInstall()}
                disabled={busy !== null || (preview.exists && !overwrite)}
              >
                {busy === 'install' ? '安装中…' : preview.exists ? '替换' : '安装'}
              </Button>
            </>
          ) : (
            <>
              <span className="flex-1" />
              <Button variant="secondary" onClick={close}>
                取消
              </Button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
