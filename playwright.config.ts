import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests for the critical paths (quote request to booked visit, the
 * contractor's view of it). They run against a dev server with demo data:
 *
 *   npm run seed:demo -- --photos <dir>
 *   npm run dev
 *   npm run test:e2e
 *
 * E2E_BASE_URL points them at another running instance.
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:5000",
    trace: "off",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } },
  ],
});
