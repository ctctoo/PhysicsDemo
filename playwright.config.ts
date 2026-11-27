import { defineConfig } from '@playwright/test';

/**
 * E2E 默认用本机 Edge（Windows 自带），不额外下载 Chromium。
 * CI 若没有 Edge，设置 PW_CHANNEL=chromium 并安装 Playwright 浏览器。
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5173',
    channel: (process.env.PW_CHANNEL as 'msedge' | 'chromium' | undefined) ?? 'msedge',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --port 5173 --strictPort',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
