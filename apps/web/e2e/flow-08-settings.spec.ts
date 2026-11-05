import { test, expect } from '@playwright/test';
import { ensureAdmin, ensureScanned, login } from './helpers.ts';

/**
 * 流程 8 · 设置与用户管理（P2）。**未验证**。
 *
 * 两件事：配置落库后刷新仍在；管理员能建号。
 * 权限那一半（普通用户看不到管理项）需要第二个账号，暂时靠 api_test 的 403 用例覆盖。
 */
test.describe('流程 8 · 设置与用户管理', () => {
  test.beforeEach(async ({ request }) => {
    await ensureAdmin(request);
    await ensureScanned(request);
  });

  test('定时刷新落库，刷新页面仍在', async ({ page }) => {
    await login(page);
    await page.goto('/settings');
    await page.getByRole('button', { name: '音乐库', exact: true }).click();

    // 选「15 分钟」→ 刷新页面，仍然是 15 分钟（存在 server_settings 里）。
    await page.getByRole('button', { name: '15 分钟', exact: true }).click();
    await page.reload();
    await page.getByRole('button', { name: '音乐库', exact: true }).click();
    await expect(page.getByRole("button", { name: "15 分钟", exact: true })).toBeDisabled();
  });

  test('管理员能新建用户', async ({ page }) => {
    await login(page);
    await page.goto('/settings');
    await page.getByRole('button', { name: '用户管理', exact: true }).click();

    // 表单默认是收起的，先点「新建用户」。
    await page.getByRole('button', { name: '新建用户' }).click();
    await page.getByPlaceholder('用户名（最多 64 个字符）').fill('e2e-user');
    await page.getByPlaceholder('口令（至少 8 位）').fill('password123');
    await page.getByRole('button', { name: '创建' }).click();

    await expect(page.getByText('e2e-user')).toBeVisible();
  });
});
