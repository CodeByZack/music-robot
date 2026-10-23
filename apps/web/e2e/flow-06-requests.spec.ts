import { test, expect } from '@playwright/test';
import { ensureAdmin, ensureScanned, login } from './helpers.ts';

/**
 * 流程 6 · 点歌（P1）。**未验证**。
 *
 * 用户搜不到 → 点歌提交 → 管理员在设置页看到。
 * `request-dialog.tsx` 挂在两处：search.tsx（搜不到时）与 requests-section.tsx。
 */
test.describe('流程 6 · 点歌', () => {
  test.beforeEach(async ({ request }) => {
    await ensureAdmin(request);
    await ensureScanned(request);
  });

  test.fixme('搜不到时能点歌，管理员能看到', async ({ page }) => {
    await login(page);

    // ① 搜一个库里没有的名字 → 出现点歌入口。
    await page.goto('/search?q=这个歌名一定不存在xyz');
    await page.getByRole('button', { name: /点歌|请求这首歌/ }).click();

    // ② 填歌名提交。
    await page.getByPlaceholder('歌名').fill('E2E 想听的歌');
    await page.getByRole('button', { name: '提交' }).click();
    await expect(page.getByText(/已提交点歌请求|已经请求过/)).toBeVisible();

    // ③ 管理员在设置里看到它。
    await page.goto('/settings');
    await page.getByRole('button', { name: '点歌请求', exact: true }).click();
    await expect(page.getByText('E2E 想听的歌')).toBeVisible();
  });
});
