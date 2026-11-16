import { useEffect, useState } from 'react';
import { api } from '@/lib/client.ts';
import { messageOf, useSession } from '@/lib/session.tsx';

/**
 * 登录页。形态照 fnOS 那版（不对称构图 + 宽字距全大写小标签 + 白底主按钮），
 * 理由见 docs/design.md §7.1 与 §7.2。
 *
 * ## 为什么这里还有「创建管理员」
 *
 * 后端 `POST /api/auth/register` 只在**库为空**时可用（第一个注册的成为 admin，
 * 之后一律 403）。以前前端没接它 —— 自托管部署完的人只能翻文档 curl，
 * 这是个真实的产品缺口（2026-10-22 补上）。
 *
 * 所以进页面先问一次 `GET /api/auth/status`：
 *   · `registration_open: true`  → 显示「首次使用？创建管理员」；
 *   · `false`                    → 只显示登录，跟以前一样。
 * 建号成功后**直接登录**（register 不返回令牌，顺手调一次 login）。
 */
export default function LoginPage() {
  const { login } = useSession();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 库里有没有用户 —— null = 还在问后端，按钮先不给。 */
  const [canRegister, setCanRegister] = useState<boolean | null>(null);
  const [mode, setMode] = useState<'login' | 'register'>('login');

  useEffect(() => {
    let alive = true;
    api.auth
      .status()
      .then((s) => {
        if (alive) setCanRegister(s.registration_open);
      })
      // 状态查不到就当注册不可用：宁可少给一个入口，也不给一个点下去 403 的。
      .catch(() => {
        if (alive) setCanRegister(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const registering = mode === 'register';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (registering && password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    try {
      if (registering) {
        await api.auth.register(username.trim(), password);
      }
      await login(username.trim(), password);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const field =
    'h-11 w-full rounded-lg border-0 bg-surface px-4 text-ink outline-0 transition-shadow placeholder:text-ink-4 focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-accent)_34%,transparent)]';

  return (
    <div className="fixed inset-0 z-50 flex">
      <span className="absolute top-[38px] left-[40px] text-micro tracking-[.28em] text-ink-4 uppercase max-[640px]:hidden">
        Personal Music Archive
      </span>
      <span className="absolute bottom-[38px] left-[40px] text-micro tracking-[.28em] text-ink-4 uppercase max-[640px]:hidden">
        Tracks // Albums // Artists
      </span>
      <span className="absolute top-1/2 right-[34px] -translate-y-1/2 text-micro tracking-[.3em] text-ink-4 uppercase [writing-mode:vertical-rl] max-[640px]:hidden">
        music-robot
      </span>

      <form
        onSubmit={submit}
        className="mr-[14%] ml-auto w-[340px] self-center max-[900px]:mx-auto max-[640px]:w-[calc(100%-40px)]"
      >
        <div className="mb-8 flex items-center gap-3">
          <span className="flex size-[52px] items-center justify-center rounded-2xl bg-accent-strong text-canvas shadow-[0_1px_4px_#0006]">
            <svg className="ico-xl" viewBox="0 0 16 16" fill="currentColor">
              <path d="M6 12.5a2 2 0 1 1-1.5-1.94V4.2l7-1.6v7.4a2 2 0 1 1-1.5-1.94V5.1L6 6.1z" />
            </svg>
          </span>
          <span>
            <b className="block text-brand leading-8 font-semibold">music-robot</b>
            <span className="text-xs text-ink-3">
              {registering ? '首次使用：创建管理员' : '自建音乐服务器'}
            </span>
          </span>
        </div>

        <label className="mb-4 block">
          <span className="mb-2 block text-xs text-ink-3">用户名</span>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            placeholder="请输入用户名"
            className={field}
          />
        </label>

        <label className="mb-4 block">
          <span className="mb-2 block text-xs text-ink-3">密码</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={registering ? 'new-password' : 'current-password'}
            placeholder="请输入密码"
            className={field}
          />
        </label>

        {registering && (
          <label className="mb-4 block">
            <span className="mb-2 block text-xs text-ink-3">再输一次密码</span>
            <input
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              placeholder="请再次输入密码"
              className={field}
            />
          </label>
        )}

        {error && (
          <p className="mb-4 rounded-md bg-accent-soft px-4 py-3 text-note leading-[18px] text-accent">
            {error}
          </p>
        )}

        <div className="mt-1 mb-5 flex items-center justify-between text-xs text-ink-3">
          {registering ? (
            <span>第一个账号自动成为管理员</span>
          ) : (
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="accent-accent" />
              记住账号
            </label>
          )}
        </div>

        <button
          type="submit"
          disabled={busy || !username || !password || (registering && !confirm)}
          className="h-11 w-full rounded-lg bg-ink text-sm font-medium text-canvas transition-opacity hover:opacity-[.88] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? (registering ? '创建中…' : '登录中…') : registering ? '创建管理员' : '登录'}
        </button>

        {canRegister === true && (
          <button
            type="button"
            onClick={() => {
              setMode(registering ? 'login' : 'register');
              setError(null);
            }}
            className="mt-4 w-full text-center text-xs text-ink-3 transition-colors hover:text-ink"
          >
            {registering ? '已经有账号？去登录' : '首次使用？创建管理员'}
          </button>
        )}
      </form>
    </div>
  );
}
