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
 *
 * Every run adds its own requests from new @example.com addresses (estimate
 * emails are stored, never delivered, without an email provider), one
 * simulated post per project, and books and then cancels visits, so the demo
 * calendar does not fill up. The contractor session is kept in e2e/.auth
 * between runs because sign-ins are limited per account.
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
    // Long enough for a slow dev-server compile, short enough that a wrong selector fails fast.
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
    trace: "off",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 } } },
  ],
});
