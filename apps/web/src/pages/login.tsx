import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { api } from '@/lib/client.ts';
import { messageOf, useSession } from '@/lib/session.tsx';
import { Button } from '@/components/button.tsx';
import { Checkbox } from '@/components/ui/checkbox.tsx';
import { Field, FieldError, FieldLabel } from '@/components/ui/field.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Label } from '@/components/ui/label.tsx';

/**
 * 登录页。形态照 fnOS 那版（不对称构图 + 宽字距全大写小标签 + 白底主按钮），
 * 理由见 docs/design.md。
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
/**
 * 登录 / 建号表单的校验规则。**两种模式共用一份** —— 只有「要不要校验再来一次密码」
 * 随模式变，拆成两个 schema 只会让同一句话写两遍。
 *
 * 不在这里 `.trim()`：那会让 zod 的输入类型和输出类型分叉，RHF 的泛型跟着变复杂；
 * 用户名在提交时 trim 一次就够了。
 */
const makeSchema = (registering: boolean) =>
  z
    .object({
      username: z.string().min(1, '请输入用户名'),
      password: z.string().min(1, '请输入密码'),
      confirm: z.string(),
    })
    .superRefine((v, ctx) => {
      if (registering && v.password !== v.confirm) {
        ctx.addIssue({ code: 'custom', path: ['confirm'], message: '两次输入的密码不一致' });
      }
    });

type LoginValues = z.infer<ReturnType<typeof makeSchema>>;

export default function LoginPage() {
  const { login } = useSession();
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
  const schema = useMemo(() => makeSchema(registering), [registering]);
  const form = useForm<LoginValues>({
    resolver: zodResolver(schema),
    defaultValues: { username: '', password: '', confirm: '' },
  });
  const { errors } = form.formState;

  /** 到这里说明 zod 已经过了；剩下的错误只可能是服务端给的。 */
  async function submit(values: LoginValues) {
    setError(null);
    setBusy(true);
    const username = values.username.trim();
    try {
      if (registering) {
        await api.auth.register(username, values.password);
      }
      await login(username, values.password);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  // 登录页的输入框比设置页大一档：这一屏只有三个字段，留白优先
  const inputCls = 'h-11 rounded-lg border-0 bg-secondary px-4 text-base placeholder:text-foreground/40';

  return (
    <div className="fixed inset-0 z-50 flex">
      <span className="absolute top-[38px] left-[40px] text-xs tracking-[.28em] text-foreground/40 uppercase max-[640px]:hidden">
        Personal Music Archive
      </span>
      <span className="absolute bottom-[38px] left-[40px] text-xs tracking-[.28em] text-foreground/40 uppercase max-[640px]:hidden">
        Tracks // Albums // Artists
      </span>
      <span className="absolute top-1/2 right-[34px] -translate-y-1/2 text-xs tracking-[.3em] text-foreground/40 uppercase [writing-mode:vertical-rl] max-[640px]:hidden">
        music-robot
      </span>

      <form
        onSubmit={form.handleSubmit(submit)}
        className="mr-[14%] ml-auto w-[340px] self-center max-[900px]:mx-auto max-[640px]:w-[calc(100%-40px)]"
      >
        <div className="mb-8 flex items-center gap-3">
          <span className="flex size-[52px] items-center justify-center overflow-hidden rounded-2xl bg-primary text-primary-foreground shadow-sm">
            <img src="/icon-192.png" alt="" className="size-full object-cover" draggable={false} />
          </span>
          <span>
            <b className="block text-3xl leading-8 font-semibold">music-robot</b>
            <span className="text-xs text-muted-foreground">
              {registering ? '首次使用：创建管理员' : '自建音乐服务器'}
            </span>
          </span>
        </div>

        <Field className="mb-4" data-invalid={errors.username ? true : undefined}>
          <FieldLabel htmlFor="login-username">用户名</FieldLabel>
          <Input
            id="login-username"
            {...form.register('username')}
            autoComplete="username"
            placeholder="请输入用户名"
            aria-invalid={!!errors.username}
            className={inputCls}
          />
          <FieldError errors={[errors.username]} />
        </Field>

        <Field className="mb-4" data-invalid={errors.password ? true : undefined}>
          <FieldLabel htmlFor="login-password">密码</FieldLabel>
          <Input
            id="login-password"
            type="password"
            {...form.register('password')}
            autoComplete={registering ? 'new-password' : 'current-password'}
            placeholder="请输入密码"
            aria-invalid={!!errors.password}
            className={inputCls}
          />
          <FieldError errors={[errors.password]} />
        </Field>

        {registering && (
          <Field className="mb-4" data-invalid={errors.confirm ? true : undefined}>
            <FieldLabel htmlFor="login-confirm">再输一次密码</FieldLabel>
            <Input
              id="login-confirm"
              type="password"
              {...form.register('confirm')}
              autoComplete="new-password"
              placeholder="请再次输入密码"
              aria-invalid={!!errors.confirm}
              className={inputCls}
            />
            <FieldError errors={[errors.confirm]} />
          </Field>
        )}

        {error && (
          <p className="mb-4 rounded-md bg-secondary px-4 py-3 text-sm leading-[18px] text-primary">
            {error}
          </p>
        )}

        <div className="mt-1 mb-5 flex items-center justify-between text-xs text-muted-foreground">
          {registering ? (
            <span>第一个账号自动成为管理员</span>
          ) : (
            <div className="flex items-center gap-2">
              <Checkbox id="login-remember" />
              <Label htmlFor="login-remember" className="text-xs text-muted-foreground">
                记住账号
              </Label>
            </div>
          )}
        </div>

        <Button
          type="submit"
          variant="primary"
          disabled={busy}
          className="h-11 w-full rounded-lg text-sm font-medium"
        >
          {busy ? (registering ? '创建中…' : '登录中…') : registering ? '创建管理员' : '登录'}
        </Button>

        {canRegister === true && (
          <button
            type="button"
            onClick={() => {
              setMode(registering ? 'login' : 'register');
              setError(null);
              form.reset();
            }}
            className="mt-4 w-full text-center text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            {registering ? '已经有账号？去登录' : '首次使用？创建管理员'}
          </button>
        )}
      </form>
    </div>
  );
}
