import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { changedFiles, ensureAdmin, ensureScanned, extractCover, login, probeTags, snapshotLibrary } from './helpers.ts';

/**
 * 流程 3 · 改歌曲信息（P0）。
 *
 * 这一页有**两段闸**，用例必须分别验：
 *
 * 1. 「保存到数据库」—— 列表立刻变（数据库即真相），但磁盘上**一个字节都没动**；
 * 2. 「同步到文件」—— 必须**先预览**才允许写；预览同样不落盘，只有「写入文件」才真写。
 *
 * 最有价值的两条断言都是「不该变的东西没变」：
 *   * 保存后 `snapshotLibrary()` 与之前完全相等；
 *   * 预览后依然相等，写入后才有且只有 1 个文件变化，且它的 TIT2 等于数据库里那个标题。
 * 只断言界面上的「已写入文件」是不够的 —— 那句话和磁盘没有必然关系。
 */
test.describe('流程 3 · 改歌曲信息', () => {
  test.beforeEach(async ({ request }) => {
    await ensureAdmin(request);
    await ensureScanned(request);
  });

  test('保存到数据库不碰文件，同步到文件才落盘', async ({ page }) => {
    // 名字要中性：`[title="更多操作"].first()` 命中的是**列表第一行**，
    // 不一定是「老男孩」（实测是「华夏传说」）。叫「老男孩E2E」会让人以为改错了。
    const NEW = 'E2E 改名测试';
    await login(page);
    await page.goto("/library");

    // ⚠️ 等列表**真的渲染出来**再点 ⋯ —— 没数据时页面停在「载入中…」，
    //    点下去只会报「点击超时」，看着像选择器写错了。
    await expect(page.getByText(/共 \d+ 首/)).toBeVisible({ timeout: 15_000 });
    const before = snapshotLibrary();

    // ① 进编辑页。
    await page.locator('[title="更多操作"]').first().click();
    await page.getByText('编辑歌曲信息').click();
    await expect(page.getByLabel('标题')).toBeVisible();

    // ② 改标题 → 保存到数据库。
    await page.getByLabel('标题').fill(NEW);
    // 2026-11-06：按钮文案改成了「保存」/「保存 (N)」（不再叫「保存到数据库」）
    await page.getByRole('button', { name: /^保存/ }).click();
    await expect(page.getByText(/已保存 \d+ 处到数据库/)).toBeVisible({ timeout: 15_000 });

    // ③ **关键**：数据库改了，文件必须一个字节都没动。
    expect(snapshotLibrary()).toEqual(before);

    // ④ 回列表：标题已经是新的 —— 数据库就是应用层的真相。
    await page.goto("/library");
    await expect(page.getByText(NEW, { exact: true }).first()).toBeVisible();

    // ⑤ 再进编辑页 → 预览差异。**预览同样不落盘**。
    await page.locator('[title="更多操作"]').first().click();
    await page.getByText('编辑歌曲信息').click();
    // 2026-11-06：「预览差异」并进了「同步到文件」弹窗 —— 打开即自动预览，
    // 「写入文件」变可用就说明预览回来了（比找文案更可靠）。
    await page.getByRole('button', { name: '同步到文件' }).click();
    const syncDialog = page.getByRole('dialog', { name: '同步到文件' });
    await expect(syncDialog.getByRole('button', { name: /写入文件/ })).toBeEnabled({ timeout: 15_000 });
    expect(snapshotLibrary()).toEqual(before);

    // ⑥ 写入文件 → 磁盘真的变了，且 TIT2 等于数据库里那个标题。
    await syncDialog.getByRole('button', { name: /写入文件/ }).click();
    await expect(syncDialog.getByText(/已写入文件/)).toBeVisible({ timeout: 15_000 });
    expect(snapshotLibrary()).not.toEqual(before);

    const dir = fs.readFileSync('/tmp/mr-e2e-library-path', 'utf8').trim();
    const touched = changedFiles(before);
    expect(touched.length).toBe(1);
    expect(probeTags(path.join(dir, touched[0])).title).toBe(NEW);

    // ⑦ 换封面：上传 1×1 PNG → 预览 → 写入（封面也属于文件层）。
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    await page.locator('input[type=file]').setInputFiles({
      name: 'cover.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    // 封面现在也是**数据库字段**：先「保存」进 song_covers，再同步到文件。
    await page.getByRole('button', { name: /^保存/ }).click();
    await expect(page.getByText(/已保存 \d+ 处到数据库/)).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: '同步到文件' }).click();
    const coverDialog = page.getByRole('dialog', { name: '同步到文件' });
    await expect(coverDialog.getByRole('button', { name: /写入文件/ })).toBeEnabled({ timeout: 15_000 });
    await coverDialog.getByRole('button', { name: /写入文件/ }).click();
    await expect(coverDialog.getByText(/已写入文件/)).toBeVisible({ timeout: 15_000 });

    // 封面也要验到字节：APIC 帧存在、是合法 PNG（我们上传的就是 PNG）。
    const coverPath = path.join(os.tmpdir(), `e2e-cover-${Date.now()}.png`);
    const cover = extractCover(path.join(dir, touched[0]), coverPath);
    expect(cover, "没导出封面：APIC 可能没写进去").not.toBeNull();
    expect(cover!.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(cover!.length).toBe(PNG.length);

    // ⑧ 回列表：标题仍是数据库里那个。
    await page.goto("/library");
    await expect(page.getByText(NEW, { exact: true }).first()).toBeVisible();
  });
});
