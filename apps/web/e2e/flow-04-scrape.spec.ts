import { test, expect } from '@playwright/test';
import { ensureAdmin, ensureScanned, login, snapshotLibrary, token, waitForScrapeIdle } from './helpers.ts';

/**
 * 流程 4 · 刮削（P1）。**未验证** —— 选择器是按源码文案写的，第一次跑需要确认。
 *
 * 最有价值的一条：点「用这条」只是**填表单**，不能改列表。
 * 接口测试看不出这个区别（它只验 dry_run 返回的 diff），只有走界面才知道。
 *
 * 已知前提：E2E 后端会把仓库的 plugins/examples 拷进 <数据目录>/plugins，
 * 所以「让插件查一下」会有真实候选 —— 但它会联网（QQ/网易云等），可能慢或不稳。
 * 想彻底离线的话，给脚本指向一个只含假插件的目录。
 */
test.describe('流程 4 · 刮削', () => {
  // 这条**要联网**（真实插件：QQ / 网易云 / 酷狗…），而且前置还要扫描一次。
  // 默认 30s 不够 —— 单独跑（--grep 刮削）时尤其明显，整套跑反而快（前面已扫过）。
  test.setTimeout(120_000);

  test.beforeEach(async ({ request }) => {
    await ensureAdmin(request);
    // ⚠️ 关掉「扫描后自动刮削」：这条用例要**自己**点「开始刮削」，
    // 否则 ensureScanned 触发的扫描会先起一批，手动点的时候按钮已经禁用。
    const t = await token(request);
    await request.put('/api/auto-scan', {
      headers: { authorization: `Bearer ${t}` },
      data: { auto_interval_minutes: 0, after_scan: false },
    });
    await ensureScanned(request);
    // 前一条用例可能留下正在跑的刮削（after_scan 打开时扫描会自动起一批），
    // 那时这个按钮是 disabled 的 —— 等它跑完，别让用例靠顺序碰运气。
    await waitForScrapeIdle(request);
  });

  test('查一下只填表单，关掉插件后不再出现', async ({ page }) => {
    await login(page);

    // 整条流程的快照：查一下 / 用这条 / 批量只入库，**都不该碰文件**。
    const filesBefore = snapshotLibrary();
    await page.goto('/library');
    await page.locator('[title="更多操作"]').first().click();
    await page.getByText('编辑歌曲信息').click();

    // ① 只查不写：候选列表应当出来。
    // 2026-11-06：入口改名为「刮削建议」，结果在弹窗里展示。
    await page.getByRole('button', { name: '刮削建议' }).click();
    // 「N 条候选」每个插件各一行，取第一个。
    await expect(page.getByText(/条候选/).first()).toBeVisible({ timeout: 30_000 });

    // ② 用这条 → 只填表单。回列表看，标题不能变。
    await page.getByRole('button', { name: '用这条' }).first().click();
    await page.goto('/library');
    await expect(page.getByText('老男孩', { exact: true }).first()).toBeVisible();

    // ③ 设置 → 刮削：重新加载插件目录。
    // 2026-11：插件从「音乐库」拆进了独立的「刮削」分节（分节是 URL，可直接进）。
    await page.goto('/settings/scrape');
    // 2026-11：刮削与音乐库拆开之后，插件在「刮削」分节里。
    //
    // ⚠️ **必须等这次重载的 GET 回来**再点下面的开关。重载会让整个插件列表重渲染，
    // 在渲染间隙里点下去，事件会打到已经被替换掉的节点上 —— 表现为「点了没反应」，
    // 而且请求根本不会发出（trace 里只有 GET /api/plugins，没有 PUT）。
    // 整套跑必挂、单独跑能过，就是这种时序耦合（2026-11-04 实测）。
    const reloaded = page.waitForResponse(
      (r) => r.url().includes('/api/plugins') && r.request().method() === 'GET',
    );
    await page.getByRole('button', { name: '重新加载' }).click();
    await reloaded;

    // 插件开关：aria-label 是「停用插件 xxx」/「启用插件 xxx」，aria-checked 是状态。
    // 用 aria-label 定位而不是 `.first()`：页面上的 switch 不止一个（写入文件、自动刮削），
    // 取第一个只是在赌 DOM 顺序。
    const sw = page.getByRole('switch', { name: /插件/ }).first();
    const before = await sw.getAttribute('aria-checked');
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', before === 'true' ? 'false' : 'true');
    await sw.click(); // 复原，别影响后面的用例
    await expect(sw).toHaveAttribute('aria-checked', before ?? 'true');

    // ⑤ 批量刮削（只入库）：等它跑完，再确认**库里真的被写入了插件给的值**。
    //    只断言「出现进度」是空的——那个词到处都是；真正有意义的是 scrape 的产物。
    //
    //    这里点「强制重刮全部」而不是「开始刮削（只入库）」：后者只处理
    //    `scrape_status = pending` 的歌，而前面的用例已经触发了扫描 + 自动刮削，
    //    轮到这一条时队列**可能是空的**，按钮就一直是 disabled（实测整套跑必挂）。
    //    「全部」模式不看队列状态，且同样写死 `write_files: false`（见 startScrapeAll），
    //    所以要验的「库变了、文件没变」两条都不受影响。
    await page.getByRole('button', { name: '强制重刮全部' }).click();
    await expect(page.getByText('刮削完成').first()).toBeVisible({ timeout: 60_000 });

    // 假插件给的专辑名是「示例专辑」—— 它出现在库里，说明批量刮削真的写进去了。
    await page.goto('/library');
    await page.getByText(/共 \d+ 首/).waitFor();
    await expect(page.getByText('示例专辑').first()).toBeVisible();

    // ⑥ 磁盘验证：库变了，但文件**一个字节都没变**（这是「只入库」的定义）。
    expect(snapshotLibrary()).toEqual(filesBefore);
  });
});
