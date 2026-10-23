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

/**
 * 读 mp3 的某个 ID3v2 文本帧（TIT2 标题 / TPE1 歌手 / TALB 专辑）。
 *
 * 为什么不用 ffprobe：CI 上不保证有。
 * 为什么不用项目自己的解析器：**读写同源**，写错了读可能也错，那是自证。
 * 这里是一份刻意独立的最小实现，只认测试关心的几个帧 —— 它错了测试会挂，不会掩护。
 */
export function readId3Text(file: string, frameId: string): string | null {
  const buf = fs.readFileSync(file);
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return null;
  const ver = buf[3];
  const size =
    ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
  const end = Math.min(10 + size, buf.length);
  let p = 10;
  while (p + 10 <= end) {
    const id = buf.toString('latin1', p, p + 4);
    const fsz =
      ver >= 4
        ? ((buf[p + 4] & 0x7f) << 21) |
          ((buf[p + 5] & 0x7f) << 14) |
          ((buf[p + 6] & 0x7f) << 7) |
          (buf[p + 7] & 0x7f)
        : buf.readUInt32BE(p + 4);
    if (!/^[A-Z0-9]{4}$/.test(id) || fsz <= 0) break;
    if (id === frameId) {
      const enc = buf[p + 10];
      const body = buf.subarray(p + 11, p + 10 + fsz);
      const raw =
        enc === 3 ? body.toString('utf8') : enc === 1 ? body.toString('utf16le') : body.toString('latin1');
      return raw.replace(/\0+$/, '').replace(/^\uFEFF/, '');
    }
    p += 10 + fsz;
  }
  return null;
}

/** 曲库目录里相对 before 快照**发生了变化**的文件名。 */
export function changedFiles(before: Record<string, string>): string[] {
  const now = snapshotLibrary();
  return Object.keys(now).filter((k) => now[k] !== before[k]);
}

/**
 * 读 mp3 的封面（ID3v2 的 APIC 帧）。
 *
 * APIC 的结构：[编码 1][MIME 以 \0 结尾][图片类型 1][描述 以 \0 结尾][图片数据]
 * 编码决定描述的终止方式：UTF-16 是双字节 \0，其它是单字节。
 *
 * 返回 { mime, bytes }，没有 APIC 帧则返回 null。
 */
export function readId3Cover(file: string): { mime: string; bytes: Buffer } | null {
  const buf = fs.readFileSync(file);
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return null;
  const ver = buf[3];
  const size =
    ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
  const end = Math.min(10 + size, buf.length);
  let p = 10;
  while (p + 10 <= end) {
    const id = buf.toString('latin1', p, p + 4);
    const fsz =
      ver >= 4
        ? ((buf[p + 4] & 0x7f) << 21) |
          ((buf[p + 5] & 0x7f) << 14) |
          ((buf[p + 6] & 0x7f) << 7) |
          (buf[p + 7] & 0x7f)
        : buf.readUInt32BE(p + 4);
    if (!/^[A-Z0-9]{4}$/.test(id) || fsz <= 0) break;
    if (id === 'APIC') {
      const start = p + 10;
      const enc = buf[start];
      let q = start + 1;
      const mimeEnd = buf.indexOf(0, q);
      const mime = buf.toString('latin1', q, mimeEnd);
      q = mimeEnd + 1 + 1; // 跳过 MIME 的 \0 和图片类型那 1 字节
      // 描述：UTF-16（enc 1/2）是双字节 0 终止，否则单字节
      if (enc === 1 || enc === 2) {
        while (q + 1 < start + fsz && !(buf[q] === 0 && buf[q + 1] === 0)) q += 2;
        q += 2;
      } else {
        q = buf.indexOf(0, q) + 1;
      }
      return { mime, bytes: buf.subarray(q, start + fsz) };
    }
    p += 10 + fsz;
  }
  return null;
}
