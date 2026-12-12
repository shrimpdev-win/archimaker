import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  // Refuses a stale out/ (no build step here); ARCHIMAKER_E2E_SKIP_BUILD_CHECK=1 bypasses.
  globalSetup: "./tests/global-setup.mjs",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  reporter: [
    ["list"],
    ["json", { outputFile: process.env.QUALITY_E2E_OUTPUT ?? "quality-results/playwright.json" }],
  ],
  use: {
    locale: "ko-KR",
    baseURL: "http://127.0.0.1:43123",
    channel: "chrome",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node scripts/serve.mjs",
    url: "http://127.0.0.1:43123",
    reuseExistingServer: !process.env.CI,
  },
});
