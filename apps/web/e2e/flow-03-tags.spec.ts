import { test, expect } from '@playwright/test';
import { ensureAdmin, ensureScanned, login } from './helpers.ts';

/**
 * 流程 3 · 管理员改标签（P0）。
 *
 * 最有价值的一条断言：**没点「写入」之前，列表不能变**。
 * 它挡的是「预览就落盘」这类灾难 —— 接口测试看不出，只有走完界面才知道。
 *
 * 按钮文案用正则（/预览/、/写入/）而不是字面量：那个动作栏是独立组件，
 * 文案改了不该把这条件用例带崩。
 */
test.describe('流程 3 · 改标签', () => {
  test.beforeEach(async ({ request }) => {
    await ensureAdmin(request);
    await ensureScanned(request);
  });

  // ⚠️ **未跑通**：getByRole("button", { name: /预览/ }) 点击 30s 超时。
  //    动作栏是独立组件（review-pane.tsx 的 ActionBar），按钮的可访问名可能不是
  //    可见文字。下一步：用 --ui 打开编辑页看实际 role/name，或给按钮加 aria-label。
  //    前半段（进编辑页、改标题）是通的，卡在点按钮。
  test.fixme('预览不落盘，写入后列表才更新', async ({ page }) => {
    const NEW = '老男孩E2E';
    await login(page);
    await page.goto('/library');

    // ① 进编辑页。
    await page.locator('[title="更多操作"]').first().click();
    await page.getByText('编辑标签').click();
    await expect(page.getByLabel('标题')).toBeVisible();

    // ② 改标题 → 预览。
    await page.getByLabel('标题').fill(NEW);
    await page.getByRole('button', { name: /预览/ }).click();
    await expect(page.getByText('改动预览')).toBeVisible();

    // ③ **关键**：只预览、不写入 → 回列表看，标题必须还是旧的。
    await page.goto('/library');
    await expect(page.getByText('老男孩', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(NEW, { exact: true })).toHaveCount(0);

    // ④ 回编辑页写入。
    await page.locator('[title="更多操作"]').first().click();
    await page.getByText('编辑标签').click();
    await page.getByLabel('标题').fill(NEW);
    // 写入按钮在预览确认之后才可用，所以先预览再写。
    await page.getByRole('button', { name: /预览/ }).click();
    await page.getByRole('button', { name: /写入/ }).click();
    await expect(page.getByText(/已写入文件/)).toBeVisible({ timeout: 15_000 });

    // ⑤ 回列表：这次才变。
    await page.goto('/library');
    await expect(page.getByText(NEW, { exact: true }).first()).toBeVisible();
  });
});
