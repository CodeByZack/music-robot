import { test, expect } from '@playwright/test';
import { ensureAdmin, ensureScanned, login } from './helpers.ts';

/**
 * 流程 2 · 听歌（P0）。
 *
 * 只覆盖**读**的那一圈：曲库 → 搜索 → 专辑 → 歌手 → 收藏。
 * 播放（/api/stream）需要真的解码音频，且声音在 CI 里没法断言，单独留给
 * api_test.mjs 的 Range 用例 —— 这里只保证「点得开、看得见」。
 */
test.describe('流程 2 · 听歌', () => {
  test.beforeEach(async ({ request }) => {
    await ensureAdmin(request);
    await ensureScanned(request);
  });

  test('曲库有歌，搜索、专辑、歌手、收藏都能打开', async ({ page }) => {
    await login(page);

    // ① 曲库：脚本拷进去的两首都在。
    await expect(page.getByText('老男孩', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('华夏传说', { exact: true }).first()).toBeVisible();

    // ② 搜索：顶栏输入 → 回车 → 结果里有它。
    await page.getByPlaceholder('搜索歌曲 / 歌手 / 专辑').fill('老男孩');
    await page.keyboard.press('Enter');
    await expect(page.getByText('老男孩', { exact: true }).first()).toBeVisible();

    // ③ 专辑页：能打开且不是空态。
    await page.goto('/albums');
    await expect(page.getByRole('heading', { name: '专辑' })).toBeVisible();
    await expect(page.getByText('还没有专辑。先扫描一次曲库。')).toHaveCount(0);

    // ④ 歌手页：同理。
    await page.goto('/artists');
    await expect(page.getByRole('heading', { name: '歌手' })).toBeVisible();
    await expect(page.getByText('华夏传说')).toHaveCount(0); // 歌手页不该出现歌名

    // ⑤ 收藏页：新库里是空的（空态文案），但页面能开。
    await page.goto('/favorites');
    await expect(page.getByRole('heading', { name: '收藏' })).toBeVisible();
  });
});
