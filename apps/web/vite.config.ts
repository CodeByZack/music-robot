import { defineConfig } from 'vite';

// 只用到 process.env.VITE_API_TARGET。为了这一个只读环境变量去装 @types/node
// 不划算（而 tsc --noEmit 会检查这个文件），所以就地声明最小形状。
declare const process: { env: Record<string, string | undefined> };
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * 注意：这里**几乎不用 Node API**（`import.meta.url` 是标准，两边都认）。
 *
 * 唯一的例外是下面那个 `process.env.VITE_API_TARGET`（E2E 要用它把 /api 指到隔离后端）。
 * 为了一个只读环境变量去装 `@types/node` 不划算，所以文件头就地声明了最小形状；
 * 想加更多 Node API 时，就该正经装 types 了。
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // shadcn 的约定就是 @/…；tsconfig.json 里也声明了一份，两边要一致
      '@': new URL('./src', import.meta.url).pathname,
    },
  },
  server: {
    // 开发时把 /api 代理到 Rust 服务，免得前端还要处理 CORS。
    //
    // E2E 用 VITE_API_TARGET 指到**隔离的那套后端**（见 playwright.config.ts 的 webServer），
    // 这样测试不会写到本机数据库和真实曲库。不设就还是本地 8080。
    proxy: {
      '/api': {
        target: process.env.VITE_API_TARGET ?? 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
});
