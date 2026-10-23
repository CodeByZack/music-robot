import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { changedFiles, ensureAdmin, ensureScanned, extractCover, login, probeTags, snapshotLibrary } from './helpers.ts';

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
  test('预览不落盘，写入后列表才更新', async ({ page }) => {
    // 名字要中性：`[title="更多操作"].first()` 命中的是**列表第一行**，
    // 不一定是「老男孩」（实测是「华夏传说」）。叫「老男孩E2E」会让人以为改错了。
    const NEW = 'E2E 改名测试';
    await login(page);
    await page.goto('/library');

    // ⚠️ 等列表**真的渲染出来**再点 ⋯。
    // 之前直接点：如果 /api/library 没回来，页面会停在「载入中…」，
    // click 就一直在等那个不存在的按钮 —— 报出来是「点击超时」，
    // 让人以为是选择器写错了（实际是数据没加载，见 2026-10-23 的 trace）。
    await expect(page.getByText(/共 \d+ 首/)).toBeVisible({ timeout: 15_000 });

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

    // ⑤ 换封面：上传 1×1 PNG → 预览 → 写入。
    //    写入之前先拍个哈希快照 —— 写完之后**字节必须真的变了**。
    //    只断言界面上的「已写入文件」是不够的：那句话和磁盘没有任何必然关系。
    const before = snapshotLibrary();
    //    文件输入是隐藏的（点「选择封面」才触发），setInputFiles 不需要它可见。
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    await page.locator('input[type=file]').setInputFiles({
      name: 'cover.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await page.getByRole('button', { name: /预览/ }).click();
    await expect(page.getByText('改动预览')).toBeVisible();
    await page.getByRole('button', { name: /写入/ }).click();
    await expect(page.getByText(/已写入文件/)).toBeVisible({ timeout: 15_000 });

    // ⑥ 磁盘验证：不只是「变了」，而是**字段值写对了**。
    expect(snapshotLibrary()).not.toEqual(before);

    // 找出被改的那个文件，直接用独立解析器读它的 TIT2。
    const dir = fs.readFileSync('/tmp/mr-e2e-library-path', 'utf8').trim();
    const touched = changedFiles(before);
    expect(touched.length).toBe(1);
    expect(probeTags(path.join(dir, touched[0])).title).toBe(NEW);

    // 封面也验了：APIC 帧存在、MIME 是图片、字节是合法 PNG（我们上传的就是 PNG）。
    const coverPath = path.join(os.tmpdir(), `e2e-cover-${Date.now()}.png`);
    const cover = extractCover(path.join(dir, touched[0]), coverPath);
    expect(cover, "没导出封面：APIC 可能没写进去").not.toBeNull();
    expect(cover!.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(cover!.length).toBe(PNG.length);

    // ⑦ 回列表：标题是上一步改的。
    await page.goto('/library');
    await expect(page.getByText(NEW, { exact: true }).first()).toBeVisible();
  });
});
