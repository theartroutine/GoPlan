import { defineConfig } from "@playwright/test";

const baseURL = process.env.NEXT_PUBLIC_APP_BASE_URL;
if (!baseURL || !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)) {
  throw new Error("Use pnpm test:e2e to start a disposable local stack.");
}

export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.journey.ts",
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: "list",
  timeout: 120_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    timezoneId: "UTC",
    actionTimeout: 10_000,
    trace: "off",
    video: "off",
    screenshot: "off",
  },
  projects: [
    { name: "contracts", testMatch: "*.contract.ts" },
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    { name: "phone", use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
  ],
});
