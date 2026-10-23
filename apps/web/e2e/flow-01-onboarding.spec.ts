import fs from 'node:fs';
import { test, expect } from '@playwright/test';

/** 脚本（scripts/e2e-backend.sh）写下的「供测试用的音乐目录」。 */
const MUSIC_DIR = fs.readFileSync('/tmp/mr-e2e-library-path', 'utf8').trim();

/**
 * 流程 1 · 管理员首次开张（docs/e2e-flows.md 的第一条，P0）。
 *
 * 覆盖**冷启动那一刻**：库是空的、一个账号都没有，自托管的人把服务跑起来之后
 * 能自己把管理员建出来、把曲库扫进来 —— 而不是去翻文档 curl。
 *
 * 一条用例走完四件事，**顺序不能拆**（后面依赖前面真的做成了）：
 *   ① 空库 → 登录页给注册入口 → 建号 → 直接进应用；
 *   ② 换访客再看登录页 → 注册入口**必须没了**；
 *   ③ 绕过界面直接打接口 → **403**（后端也拦，不只是前端藏了按钮）；
 *   ④ 设置→音乐库：看得见库根 → 点「开始扫描」→ 跑完 → 曲库出现那两首歌。
 *
 * ⚠️ 它依赖 `scripts/e2e-backend.sh` **不预建用户、也不预先扫描** ——
 * 预建用户会关掉注册入口，预扫描会让 ④ 没东西可测。
 */
test.describe('流程 1 · 管理员首次开张', () => {
  // 这条比其它流程长：注册 + 换访客 + 打接口 + 扫一次库，30s 不够。
  test.setTimeout(90_000);

  test('空库时可建号并直接进入应用，之后注册入口关闭', async ({ page, browser, request }) => {
    await page.goto('/');

    // ① 空库 → 登录页多一个入口。这是「能不能自己开张」的关键。
    const start = page.getByRole('button', { name: '首次使用？创建管理员' });
    await expect(start).toBeVisible();
    await start.click();

    // 填注册表单（多一个「再输一次」，防手滑）。
    await page.getByPlaceholder('请输入用户名').fill('root');
    await page.getByPlaceholder('请输入密码').fill('password123');
    await page.getByPlaceholder('请再次输入密码').fill('password123');
    await page.getByRole('button', { name: '创建管理员' }).click();

    // 建号后应当**直接进去**，不用再手登一次。
    await expect(page.getByPlaceholder('搜索歌曲 / 歌手 / 专辑')).toBeVisible();
    await expect(page.getByRole('navigation').getByRole('link', { name: '音乐库' })).toBeVisible();

    // ② 换一个**全新的浏览器上下文** = 另一个没登录过的访客。
    //    用新 context 而不是点「退出」，是因为它同时验证了「令牌没串到别人身上」。
    const guest = await browser.newContext();
    const guestPage = await guest.newPage();
    await guestPage.goto('/');
    await expect(guestPage.getByPlaceholder('请输入用户名')).toBeVisible();
    await expect(guestPage.getByRole('button', { name: '首次使用？创建管理员' })).toHaveCount(0);
    await guest.close();

    // ③ 前端藏了按钮不等于后端关门。绕过界面直接打，必须 403。
    const res = await request.post('/api/auth/register', {
      data: { username: 'second', password: 'password123' },
    });
    expect(res.status()).toBe(403);

    // ④ 曲库空 → 空态必须**指路**（不是干巴巴一句「这里还没有歌」）。
    await page.goto('/library');
    await expect(page.getByText('曲库还是空的')).toBeVisible();
    await expect(page.getByText('老男孩', { exact: true })).toHaveCount(0);

    // 顺着空态的按钮走 —— 这同时验证了「指路牌真的能带路」。
    await page.getByRole('link', { name: '去设置曲库' }).click();
    await page.getByRole('button', { name: '音乐库', exact: true }).click();
    await expect(page.getByText('曲库路径')).toBeVisible();

    // ⑤ **像真用户一样把路径加进去**（不再靠 MR_LIBRARY_ROOTS 预埋）。
    //    脚本把供测试用的音乐目录写进了 /tmp/mr-e2e-library-path。
    await page.getByPlaceholder('/Volumes/外接盘/Music').fill(MUSIC_DIR);
    await page.getByRole('button', { name: '添加' }).click();

    // 加进去之后要出现「可读」的根。
    // ⚠️ 别按原字符串断言路径：/tmp 在 macOS 上是软链，后端存的是 canonical 后的
    //    /private/tmp/...，界面上显示的是后者。
    await expect(page.getByText('可读').first()).toBeVisible();

    // 顺手测一下**非法路径**：不存在目录必须 400，而且界面要把原因显示出来
    // （静默失败最糟——用户会以为加成功了）。
    await page.getByPlaceholder('/Volumes/外接盘/Music').fill('/definitely/not/here');
    await page.getByRole('button', { name: '添加' }).click();
    await expect(page.getByText(/读不到/)).toBeVisible();

    // 扫描前曲库是空的（脚本只拷了文件、没有入库）。
    await page.goto('/library');
    await expect(page.getByText('老男孩', { exact: true })).toHaveCount(0);

    // 回设置页点扫描，等进度变成「扫描完成」。
    await page.goto('/settings');
    await page.getByRole('button', { name: '音乐库', exact: true }).click();
    await page.getByRole('button', { name: '开始扫描' }).click();
    // 「扫描完成」在页面上会出现两次（进度条标题 + 下面的说明），取第一个。
    await expect(page.getByText('扫描完成').first()).toBeVisible({ timeout: 20_000 });

    // 扫完回曲库：脚本拷进去的两首都要在。
    await page.goto('/library');
    await expect(page.getByText('老男孩', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('华夏传说', { exact: true }).first()).toBeVisible();
  });
});
