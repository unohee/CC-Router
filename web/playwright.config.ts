import { defineConfig, devices } from "@playwright/test";
import { BASE_URL, E2E_PORT } from "./e2e/env";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: BASE_URL,
    timezoneId: "Asia/Seoul",
    locale: "en-US",
  },
  webServer: {
    command: `npx tsx web/e2e/fixture-server.ts --port ${E2E_PORT}`,
    cwd: "..",
    url: `${BASE_URL}/cc-router/dashboard`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    { name: "phone", use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } },
  ],
});
