import { test, expect } from '@playwright/test';
import { ensureAdmin, ensureScanned, login } from './helpers.ts';

/**
 * 流程 7 · 问题标记（P0，2026-10-22 新做的功能）。
 *
 * 用户看到信息不对 → 行菜单标一下；管理员在设置页看到 → 改好歌 → 点完成。
 */
test.describe('流程 7 · 问题标记', () => {
  test.beforeEach(async ({ request }) => {
    await ensureAdmin(request);
    await ensureScanned(request);
  });

  test('用户标记后管理员能看到，标完成即消失', async ({ page }) => {
    await login(page);

    // ① 用户在曲库行菜单里标记。
    //    登录后落在首页，那里没有行菜单，必须先回曲库。
    await page.goto('/library');
    await page.locator('[title="更多操作"]').first().click();
    await page.getByText('标记有问题').click();
    await page.getByPlaceholder('哪里不对？').fill('歌手写成了公众号名');
    await page.getByRole('button', { name: '提交' }).click();
    await expect(page.getByText('已标记。管理员会看到这条提醒。')).toBeVisible();
    await page.getByRole('button', { name: '好' }).click();

    // ② 管理员在设置页看到那条（同一个账号，这里只是换个入口）。
    await page.goto('/settings');
    await page.getByText('问题标记', { exact: true }).first().click();
    await expect(page.getByText('歌手写成了公众号名')).toBeVisible();

    // ③ 点完成后从待处理列表消失。
    await page.getByRole('button', { name: '完成' }).first().click();
    await expect(page.getByText('歌手写成了公众号名')).toHaveCount(0);
    await expect(page.getByText('没有待处理的标记')).toBeVisible();
  });
});
