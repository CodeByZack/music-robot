import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
 * 保证曲库**扫过**。脚本只把文件拷进去、没有入库，所以每条碰数据的流程
 * 都要自己把状态准备好（幂等：已有歌就跳过）。
 *
 * 两件事，顺序不能反：
 *   1. **先加库根**（如果一条都没有）—— 脚本刻意不预埋 MR_LIBRARY_ROOTS，
 *      因为那会让设置页出现一条「不是你填的」路径；
 *   2. 再触发扫描并等它跑完。
 *
 * 缺了第 1 步，扫描会直接失败：「没有配置任何曲库根，无法扫描」。
 */
export async function ensureScanned(request: APIRequestContext) {
  const t = await token(request);
  const auth = { authorization: `Bearer ${t}` };
  const lib = await (await request.get('/api/library?page_size=50', { headers: auth })).json();
  if (lib.total > 0) return;

  // ① 没有库根就先加一条（路径由 scripts/e2e-backend.sh 写进这个文件）。
  const stats = await (await request.get('/api/library/stats', { headers: auth })).json();
  if ((stats.roots ?? []).length === 0) {
    const dir = fs.readFileSync('/tmp/mr-e2e-library-path', 'utf8').trim();
    const put = await request.put('/api/library/roots', {
      headers: auth,
      data: { roots: [dir] },
    });
    expect(put.ok(), `加库根失败：${put.status()}`).toBeTruthy();
  }

  // ② 扫一次。
  const acc = await (await request.post('/api/scan', { headers: auth })).json();
  const batchId = acc.batch_id;
  for (let i = 0; i < 100; i++) {
    const job = await (await request.get(`/api/scan/${batchId}`, { headers: auth })).json();
    if (job.status !== 'running') break;
    await new Promise((r) => setTimeout(r, 200));
  }
}

/**
 * 等**正在跑的刮削**结束。
 *
 * 为什么需要：`after_scan`（扫描后自动刮削）打开时，前一条用例触发的扫描会在后台
 * 起一批刮削。刮削进行中，设置页的「开始刮削」按钮是 disabled 的 ——
 * 后面的用例点它就会一直等到超时（实测：整套跑必挂、单独跑能过）。
 * 这类**顺序耦合**不该靠「谁先跑」来保证，靠等。
 */
export async function waitForScrapeIdle(request: APIRequestContext) {
  const t = await token(request);
  const auth = { authorization: `Bearer ${t}` };
  for (let i = 0; i < 300; i++) {
    const { items } = await (await request.get('/api/jobs', { headers: auth })).json();
    const running = (items ?? []).some(
      (j: { kind: string; status: string }) => j.kind === 'scrape' && j.status === 'running',
    );
    if (!running) return;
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

/**
 * 把隔离曲库里每个音频文件的 sha256 拍个快照。
 *
 * 为什么用哈希而不是读标签：
 *   · 读标签得依赖 ffprobe（CI 上不一定有）或我们自己的解析器（读写同源，错了可能一起错）；
 *   · 而「这个文件有没有被碰过」只需要**字节有没有变** —— 哈希是最中性的证据。
 *
 * 断言方式：`expect(await snapshot()).toEqual(before)` 表示"一个字节都没动"。
 */
export function snapshotLibrary(): Record<string, string> {
  const dir = fs.readFileSync('/tmp/mr-e2e-library-path', 'utf8').trim();
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(dir).sort()) {
    if (!/\.(mp3|flac|wav|m4a)$/i.test(f)) continue;
    out[f] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');
  }
  return out;
}

/** 曲库目录里相对 before 快照**发生了变化**的文件名。 */
export function changedFiles(before: Record<string, string>): string[] {
  const now = snapshotLibrary();
  return Object.keys(now).filter((k) => now[k] !== before[k]);
}

/**
 * 用 ffprobe 读音频文件的标签（小写键）。**需要系统里有 ffmpeg**。
 *
 * 为什么用它而不是自己解析：ffprobe 是独立实现，读写不同源；而且省掉一份要维护的
 * 解析器。CI 上装 ffmpeg（`apt-get install -y ffmpeg`）即可。
 */
export function probeTags(file: string): Record<string, string> {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', file]);
  const parsed = JSON.parse(out.toString()) as { format?: { tags?: Record<string, string> } };
  const tags = parsed.format?.tags ?? {};
  return Object.fromEntries(Object.entries(tags).map(([k, v]) => [k.toLowerCase(), String(v)]));
}

/**
 * 用 ffmpeg 把内嵌封面**原样导出**成文件，返回字节；没有封面则返回 null。
 *
 * `-c:v copy` 是关键：不重新编码，导出的就是文件里存的那张图的原始字节。
 * 这样「写进去的是不是我上传的那张」才有意义 —— 只断言「有封面」挡不住转码。
 */
export function extractCover(file: string, outPath: string): Buffer | null {
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-an', '-c:v', 'copy', '-f', 'image2', outPath], {
      stdio: 'pipe',
    });
    return fs.readFileSync(outPath);
  } catch {
    return null;
  }
}
