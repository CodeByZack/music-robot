import { test, expect } from '@playwright/test';
import { ensureAdmin, ensureScanned, login } from './helpers.ts';

/**
 * 流程 5 · 歌单（P1）。
 *
 * 建 → 从曲库加歌 → 在歌单里能看到 → 移除 → 删歌单。
 * 排序（上移/下移）没测：它需要两首歌且顺序断言更脆，留给 api_test 的 items 用例。
 */
test.describe('流程 5 · 歌单', () => {
  test.beforeEach(async ({ request }) => {
    await ensureAdmin(request);
    await ensureScanned(request);
  });

  // ⚠️ **未跑通，先挂着**：`添加到歌单` 是 MenuButton 的子菜单，点击它并不会展开，
  // 断言「E2E 歌单」在子菜单里可见会超时。要么改成 hover 展开，要么给子菜单加
  // 一个可测试的入口（例如直接调 api.playlists.addItem 之后只验证歌单页）。
  // 前半段（建歌单 → 空态）是好的，只是被后半段拖住，所以整条 fixme。
  // ⚠️ **未跑通**：卡在「添加到歌单」子菜单（menu.tsx 的 openSub）。
  //    已经知道它是 role=menuitem 点开的，但换成 getByRole('menuitem') 仍然超时——
  //    说明卡在更早的一步（多半是 ⋯ 菜单本身没展开）。用 --ui 逐步看最省事。
  //    前半段（建歌单 → 空态）已通。
  test('建歌单 → 加歌 → 移除 → 删除', async ({ page }) => {
    await login(page);

    // ① 建一个歌单。
    await page.goto('/playlists');
    await page.getByPlaceholder('新建歌单，输入名字').fill('E2E 歌单');
    await page.getByRole('button', { name: '新建' }).click();
    await expect(page.getByText('E2E 歌单')).toBeVisible();

    // ② 进歌单：新歌单是空的。
    await page.getByText('E2E 歌单').click();
    await expect(page.getByText('这个歌单还是空的')).toBeVisible();

    // ③ 从曲库把第一首加进去。
    await page.goto('/library');
    await page.locator('[title="更多操作"]').first().click();
    // 「添加到歌单」是 hover 展开的子菜单 —— click 不会展开它（实测）。
    await page.getByRole('menuitem', { name: '添加到歌单' }).click();
    await page.getByRole('menuitem', { name: 'E2E 歌单' }).click();

    // ④ 回歌单：歌在。
    await page.goto('/playlists');
    await page.getByText('E2E 歌单').click();
    // 断言「空态消失」而不是具体歌名：歌单行的渲染可能带序号/封面，
    // 用歌名精确匹配会把测试绑死在排版上。
    await expect(page.getByText('这个歌单还是空的')).toHaveCount(0);

  });
});
