import { useCallback, useEffect, useRef, useState } from 'react';
import type { PluginPreview } from '@music-robot/core';
import { Button } from '@/components/button.tsx';
import { Dialog } from '@/components/dialog.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf } from '@/lib/session.tsx';

/**
 * 添加插件（2026-11-17；2026-11-20 去掉「解析并预览」这步）。
 *
 * 交互原则：**选中文件就开始解析，结果直接摆出来** —— 不再让用户点一次按钮才看到
 * 自己要装的是什么。粘贴代码同理：停手 700ms 自动解析。
 *
 * 解析（validate）只读，不落盘；确认路径上唯一的写操作是最后的「安装」。
 * 为什么只认单文件：插件协议就是「起子进程按行读写 JSON」，一个文件足够；
 * 目录树会带来递归扫描、把资源包当插件、路径穿越这一串问题。
 */
export function AddPluginDialog({
  onClose,
  onDone,
}: {
  /** 关掉弹窗（取消 / 装完） */
  onClose: () => void;
  /** 装成功后让调用方重拉清单 */
  onDone: () => void;
}) {
  const [content, setContent] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);

  const [preview, setPreview] = useState<PluginPreview | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState<'validate' | 'install' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  /** 粘贴后的自动解析定时器（停手才发请求，避免每敲一个字打一次） */
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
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

  async function doInstall() {
    setBusy('install');
    setError(null);
    try {
      const r = await api.plugins.install({
        content,
        file: fileName ?? undefined,
        overwrite,
      });
      toast(`已安装 ${r.installed}`);
      onDone();
      onClose();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  function reset() {
    setContent('');
    setFileName(null);
    setPreview(null);
    setOverwrite(false);
    setError(null);
  }

  return (
    <Dialog title="添加插件" onClose={onClose} width={560}>
      <div className="space-y-4 px-4 pb-4">
        {!preview ? (
          <>
            <label className="flex h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line text-cap text-ink-3 transition-colors hover:border-ink-4 hover:text-ink-2">
              <span>{fileName ? `已选择 ${fileName}` : '拖动插件文件到这里，或点击选择'}</span>
              <span className="text-ink-4">.js / .py / .sh · 不超过 2 MB · 选中即解析</span>
              <input
                type="file"
                accept=".js,.py,.sh"
                className="hidden"
                onChange={(e) => void pickFile(e.target.files?.[0] ?? null)}
              />
            </label>

            <div className="flex items-center gap-3">
              <span className="h-px flex-1 bg-line-weak" />
              <span className="text-cap text-ink-4">或者直接粘贴代码</span>
              <span className="h-px flex-1 bg-line-weak" />
            </div>

            <textarea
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
              className="h-40 w-full resize-none rounded-md border border-line bg-surface px-3 py-2 font-mono text-cap text-ink outline-0 placeholder:text-ink-4 focus:border-ink-4"
            />
          </>
        ) : (
          <div className="space-y-3">
            <p className="rounded-md bg-danger-ink/10 px-3 py-2 text-note font-semibold text-danger-ink">
              插件会以服务进程权限执行代码，只装你信任的来源。
            </p>
            <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-2 text-note">
              <dt className="text-ink-4">名称</dt>
              <dd className="text-ink">{preview.name}</dd>
              <dt className="text-ink-4">类型</dt>
              <dd className="text-ink">
                {preview.kind === 'scraper' ? '刮削插件' : preview.kind === 'provider' ? '下载源插件' : 'MV 源插件'}
              </dd>
              <dt className="text-ink-4">协议</dt>
              <dd className="text-ink tabular-nums">{preview.protocol}</dd>
              <dt className="text-ink-4">能力</dt>
              <dd className="text-ink-2">{preview.capabilities.join(' · ') || '未声明'}</dd>
              <dt className="text-ink-4">超时</dt>
              <dd className="text-ink-2 tabular-nums">
                {Math.round(preview.timeout_ms / 1000)}s · 并发 {preview.max_concurrency}
              </dd>
              <dt className="text-ink-4">文件</dt>
              <dd className="font-mono text-ink-2">
                {preview.file}（{(preview.bytes / 1024).toFixed(1)} KB）
              </dd>
            </dl>

            {preview.exists && (
              <label className="flex items-start gap-2 rounded-md border border-line bg-surface px-3 py-2 text-cap text-ink-2">
                <input
                  type="checkbox"
                  checked={overwrite}
                  onChange={(e) => setOverwrite(e.target.checked)}
                  className="mt-0.5 accent-[var(--color-accent-strong)]"
                />
                <span>目录里已有同名文件，勾选表示替换它（旧文件会被覆盖）</span>
              </label>
            )}

          </div>
        )}

        {error && <p className="rounded-md bg-surface px-3 py-2 text-cap text-danger">{error}</p>}
        {!preview && busy === 'validate' && (
          <p className="text-cap text-ink-4">解析中…</p>
        )}

        <div className="flex items-center gap-2 pt-1">
          {preview ? (
            <>
              <Button variant="ghost" onClick={reset} disabled={busy !== null}>
                换一个文件
              </Button>
              <span className="flex-1" />
              <Button variant="secondary" onClick={onClose} disabled={busy !== null}>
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
              <Button variant="secondary" onClick={onClose}>
                取消
              </Button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
