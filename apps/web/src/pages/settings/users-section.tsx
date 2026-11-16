import { useCallback, useState } from 'react';
import type { User } from '@music-robot/core';
import { Dialog } from '@/components/dialog.tsx';
import { Panel, PanelState, TableHead, TableRow, Tag } from '@/components/panel.tsx';
import { useToast } from '@/components/toast.tsx';
import { api } from '@/lib/client.ts';
import { messageOf, useSession } from '@/lib/session.tsx';
import { useAsync } from '@/lib/use-async.tsx';

/**
 * 设置 → 用户管理（**是设置页的一个分节，不是独立页面**，仅 admin 可见）。
 *
 * 用户 2026-10-02 要求并入设置页。分节本身对普通用户不显示（`settings.tsx` 的
 * `SECTIONS` 里标了 `adminOnly`）—— 后端那两条接口也各自挂了 `AdminUser` 提取器，
 * 所以就算直接改 URL 也拿不到数据，不是靠前端拦。
 *
 * 为什么必须有「列表」这一半：`POST /api/admin/users` 是注册关闭后唯一的建号入口，
 * 但以前只有建号没有列表 —— 建完就查不到「现在有谁」，管理界面等于一张孤零零的表单。
 *
 * **不做**的：改密码、删号。前者后端没有接口；后者会牵动 playlists / favorites /
 * history / song_requests 一串 CASCADE，没有需求就不动。
 * （页面说明原来写着「建号、改角色、改密码」，改密码并不存在 —— 2026-11-05 改掉。）
 */
export function UsersSection() {
  const { user: me } = useSession();
  const load = useCallback(() => api.users.list(), []);
  const { data, error, loading, reload } = useAsync(load, []);

  const items = data?.items ?? [];
  const [creating, setCreating] = useState(false);

  return (
    <>
      <Panel
        actions={
          <>
            <span className="text-cap text-ink-4 tabular-nums">共 {items.length} 个账号</span>
            <button
            type="button"
            onClick={() => setCreating(true)}
            className="h-9 shrink-0 rounded-full bg-accent-strong px-4 text-nav font-medium text-canvas transition-colors hover:brightness-95"
          >
              新建用户
            </button>
          </>
        }
      >
        {error ? (
          <PanelState tone="bad">{error}</PanelState>
        ) : loading ? (
          <PanelState>读取中…</PanelState>
        ) : items.length === 0 ? (
          <PanelState>还没有用户。</PanelState>
        ) : (
          <>
            <TableHead>
              <span className="min-w-0 flex-1">用户名</span>
              <span className="w-[150px] shrink-0 max-[900px]:hidden">上次登录</span>
              <span className="w-[76px] shrink-0 text-right">角色</span>
            </TableHead>
            {items.map((u) => (
              <UserRow key={u.id} user={u} isMe={u.id === me?.id} />
            ))}
          </>
        )}
      </Panel>

      {creating && (
        <CreateUserDialog
          onClose={() => setCreating(false)}
          onDone={() => {
            setCreating(false);
            reload();
          }}
        />
      )}
    </>
  );
}

/**
 * 一个用户 = 表格的一行（用户名 / 上次登录 / 角色，三列对齐）。
 *
 * 刻意**不做头像**：设置页「账号」那一块就是「用户名 + 角色 + 右侧按钮」，
 * 加了头像反而不像同一套界面。
 */
function UserRow({ user, isMe }: { user: User; isMe: boolean }) {
  return (
    <TableRow>
      <span className="min-w-0 flex-1 truncate text-lead text-ink">
        {user.username}
        {isMe && <span className="ml-2 text-cap text-ink-4">你</span>}
      </span>
      <span className="w-[150px] shrink-0 truncate text-cap text-ink-4 tabular-nums max-[900px]:hidden">
        {user.last_login ? fmtTime(user.last_login) : '从未登录'}
      </span>
      <span className="flex w-[76px] shrink-0 justify-end">
        <Tag tone={user.role === 'admin' ? 'accent' : 'mute'}>
          {user.role === 'admin' ? '管理员' : '普通用户'}
        </Tag>
      </span>
    </TableRow>
  );
}

/**
 * 建号弹窗 —— 与「点一首」用同一套弹窗外壳（`components/dialog.tsx`），
 * 站内的「填完就走」都用它（用户 2026-10-02 要求统一）。
 *
 * 校验只做**前端该做的那一份**（非空、口令长度），真正的规则在后端
 * （`normalize_username` / `validate_password`）—— 前端这层是为了少一次往返，
 * 不是安全边界。用户名重复由后端回 409，文案直接用它给的。
 */
function CreateUserDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [role, setRole] = useState<'user' | 'admin'>('user');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();

  const canSubmit = name.trim().length > 0 && pw.length >= 8;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.users.create(name.trim(), pw, role);
      toast(`已创建用户 ${name.trim()}`);
      onDone();
    } catch (e2) {
      setErr(messageOf(e2));
    } finally {
      setBusy(false);
    }
  }

  const INPUT =
    'h-9 w-full rounded-lg border-0 bg-surface px-3 text-nav text-ink outline-0 placeholder:text-ink-4';

  return (
    <Dialog title="新建用户" onClose={onClose}>
      <form onSubmit={submit} className="p-4">
        <div className="flex flex-col gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="用户名（最多 64 个字符）"
            autoComplete="off"
            className={INPUT}
          />
          <input
            type="password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            placeholder="口令（至少 8 位）"
            autoComplete="new-password"
            className={INPUT}
          />
          <div className="flex rounded-full bg-surface p-0.5">
            {(['user', 'admin'] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRole(r)}
                className={[
                  'flex-1 rounded-full px-3 py-1.5 text-cap transition-colors',
                  role === r ? 'bg-surface-press text-ink' : 'text-ink-3 hover:text-ink',
                ].join(' ')}
              >
                {r === 'user' ? '普通用户' : '管理员'}
              </button>
            ))}
          </div>
        </div>
        {/* 两种角色的差别写出来 —— 它是这张表里唯一需要解释的一项。
            ⚠️ 措辞要与**实际能力**对得上（后端各路由的守卫见
            `routes/{library,playback,playlists,jobs,tags}.rs`）：
            普通用户本来就有曲库 / 播放 / 收藏 / 歌单 / 点歌 / 自己的设置，
            原句只写「曲库、播放与点歌」漏了歌单与收藏，会让人以为建不了歌单。
            关于口令哈希的那段（argon2id / 随机盐）删了：它是实现细节，
            建号的人不需要知道，需要知道的在 `docs/` 里。 */}
        <p className="mt-2.5 text-cap leading-5 text-ink-4">
          {role === 'admin'
            ? '管理员：普通用户的功能之外，还能扫描入库、刮削、编辑歌曲、管理用户与点歌请求。'
            : '普通用户：曲库、播放、收藏、歌单、点歌。扫描刮削与用户管理只有管理员能操作。'}
        </p>
        {err && <p className="mt-2.5 text-cap text-accent">{err}</p>}
        <div className="mt-4 flex gap-2">
          <button
            type="submit"
            disabled={!canSubmit || busy}
            className="h-9 rounded-full bg-accent-strong px-4 text-nav font-medium text-canvas transition-colors hover:brightness-95 disabled:opacity-40"
          >
            {busy ? '创建中…' : '创建'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full px-4 text-nav text-ink-3 transition-colors hover:bg-surface-hover hover:text-ink"
          >
            取消
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * 毫秒时间戳 → `2026-10-02 14:33`。
 *
 * 后端所有时间戳都是**毫秒**（`crate::db::now_unix_ms()`，见 `repos/history.rs`），
 * 不是秒 —— 少乘 1000 会得到 1970 年。
 */
function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
