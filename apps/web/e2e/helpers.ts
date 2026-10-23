import { expect, type APIRequestContext, type Page } from '@playwright/test';

/** 隔离库里唯一的账号（第一个注册的自动是 admin）。 */
export const ADMIN = { username: 'root', password: 'password123' };

/**
 * 保证库里**有一个管理员**。幂等：注册关着就什么都不做。
 *
 * 为什么不走界面：流程 1 专门测注册界面，别的流程只需要"能登录"这个前提，
 * 走接口更快也更稳（不会因为按钮文案改了就把所有用例带崩）。
 */
export async function ensureAdmin(request: APIRequestContext) {
  const status = await (await request.get('/api/auth/status')).json();
  if (status.registration_open) {
    const res = await request.post('/api/auth/register', { data: ADMIN });
    expect(res.ok(), `注册管理员失败：${res.status()}`).toBeTruthy();
  }
}

/** 登录拿令牌（API 用，不是界面）。 */
export async function token(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/auth/login', { data: ADMIN });
  const body = await res.json();
  return body.token;
}

/**
 * 保证曲库**扫过**。脚本只把文件拷进去、没有入库，所以第一条碰数据的流程
 * 需要自己触发一次扫描（幂等：已有歌就跳过）。
 */
export async function ensureScanned(request: APIRequestContext) {
  const t = await token(request);
  const auth = { authorization: `Bearer ${t}` };
  const lib = await (await request.get('/api/library?page_size=50', { headers: auth })).json();
  if (lib.total > 0) return;

  const acc = await (await request.post('/api/scan', { headers: auth })).json();
  const batchId = acc.batch_id;
  for (let i = 0; i < 100; i++) {
    const job = await (await request.get(`/api/scan/${batchId}`, { headers: auth })).json();
    if (job.status !== 'running') break;
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** 走界面登录，成功后停在应用外壳里。 */
export async function login(page: Page) {
  await page.goto('/');
  await page.getByPlaceholder('请输入用户名').fill(ADMIN.username);
  await page.getByPlaceholder('请输入密码').fill(ADMIN.password);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByPlaceholder('搜索歌曲 / 歌手 / 专辑')).toBeVisible();
}
