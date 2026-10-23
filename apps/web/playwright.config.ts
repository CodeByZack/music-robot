import { defineConfig } from '@playwright/test';

/**
 * UI 端到端测试配置。
 *
 * ## 为什么是 `channel: 'chrome'`
 *
 * 用**系统已装的 Chrome**，不下载 Playwright 自带的浏览器（那个约 170MB）。
 * 装依赖时配 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`，所以仓库里没有任何浏览器二进制。
 *
 * ⚠️ 代价：Chrome 版本会随系统升级而漂。等真上 CI 时要改成
 *   `channel: process.env.CI ? undefined : 'chrome'`
 * 并在 CI 里跑一次 `npx playwright install --with-deps chromium` ——
 * CI 要的是可复现，不是省那 170MB。
 *
 * ## 隔离：自己起一套，不碰本机数据
 *
 * `webServer` 会拉起两个进程（见文件末尾）：
 *   · 后端 :18080 —— 临时 music.db + 临时曲库（拷两份夹具），由
 *     `scripts/e2e-backend.sh` 准备；
 *   · 前端 :15173 —— VITE_API_TARGET 指到上面那个后端。
 *
 * 所以测试**不会**写到本机的 tmp/music.db 和 data/，也不用你先把服务开着。
 * 唯一的前置是 `cargo build`（脚本直接跑 target/debug/music-robot）。
 */
export default defineConfig({
  testDir: './e2e',
  // 一条用例 60 秒。正常情况下 2 秒内跑完，但**单跑一条**时每条都要自己
  // 做前置（注册 + 加库根 + 扫描），刮削那条还要联网 —— 30 秒会被前后夹死。
  // 整套跑反而快（前面的用例已经把库准备好了）。
  timeout: 60_000,
  // ⚠️ **必须串行**：所有用例共用同一套 webServer（一个隔离库）。
  // 并行的话两个文件会抢着注册第一个用户，谁后到谁的注册就 403。
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  // 本地不重试（失败就是失败，别掩盖）；CI 上重试 1 次兜住偶发抖动。
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: 'http://127.0.0.1:15173',
    channel: 'chrome',
    headless: true,
    // 慢放：配合 --headed 能看清每一步。默认 0 = 全速。
    launchOptions: { slowMo: Number(process.env.PW_SLOWMO ?? 0) },
    // 只在失败时留证据，成功的用例不占磁盘。
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  // 见文件头：这两个进程用的是临时目录，跑完 Playwright 会杀掉。
  webServer: [
    {
      command: 'bash ../../scripts/e2e-backend.sh',
      url: 'http://127.0.0.1:18080/healthz',
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // 必须 --host 127.0.0.1：Vite 8 默认绑 localhost（IPv6 的 ::1），
      // Playwright 用 127.0.0.1 探活会一直连不上（实测踩过）。
      command: 'pnpm exec vite --host 127.0.0.1 --port 15173 --strictPort',
      url: 'http://127.0.0.1:15173',
      reuseExistingServer: false,
      timeout: 60_000,
      env: { VITE_API_TARGET: 'http://127.0.0.1:18080' },
    },
  ],
});
