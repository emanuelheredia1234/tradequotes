import fs from "node:fs";
import path from "node:path";
import { test as base, expect, type Browser, type BrowserContext, type BrowserContextOptions, type Page, type TestInfo } from "@playwright/test";

/** The demo business loaded by `npm run seed:demo`. */
export const DEMO = {
  slug: "cedar-and-stone-remodeling",
  name: "Cedar & Stone Remodeling",
  owner: "Sam",
  email: "demo@tradequotes.test",
  password: "cedar-stone-demo",
} as const;

/**
 * Console errors, uncaught exceptions and failed requests seen by a page. A
 * flow that "works" while the console fills with errors is not working, so
 * every test fails on these unless it names the ones it expects.
 */
export class Problems {
  readonly items: string[] = [];
  private readonly allowed: RegExp[] = [
    // Chrome's note that it did not run hideDevIndicator's init script inside the sandboxed email preview frame.
    /^console: Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed/,
  ];

  /** Expected noise for this test only, matched against the recorded line. */
  allow(pattern: RegExp): void {
    this.allowed.push(pattern);
  }

  watch(page: Page, label: string): void {
    void hideDevIndicator(page);
    const add = (line: string) => {
      if (!this.allowed.some((p) => p.test(line))) this.items.push(`[${label}] ${line}`);
    };
    page.on("console", (msg) => {
      if (msg.type() === "error") add(`console: ${msg.text().slice(0, 400)}`);
    });
    page.on("pageerror", (err) => add(`pageerror: ${String(err).slice(0, 400)}`));
    page.on("response", (res) => {
      if (res.status() >= 400) add(`http ${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`);
    });
    page.on("requestfailed", (req) => {
      const error = req.failure()?.errorText ?? "";
      // Navigating away cancels requests still in flight (images, prefetches, analytics beacons); that is not a failure.
      if (error.includes("ERR_ABORTED") || error.includes("NS_BINDING_ABORTED")) return;
      add(`request failed ${req.method()} ${new URL(req.url()).pathname}: ${error}`);
    });
  }

  /** Lines recorded since `mark`, for checks that look at one page load. */
  since(mark: number): string[] {
    return this.items.slice(mark);
  }
}

/**
 * The dev server's floating Next.js indicator sits over the bottom navigation
 * on a phone and takes the taps meant for it. It does not exist in production.
 * Errors it would report are caught as console errors instead.
 */
async function hideDevIndicator(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const hide = () => {
      const style = document.createElement("style");
      style.textContent = "nextjs-portal{display:none!important}";
      document.head.appendChild(style);
    };
    if (document.head) hide();
    else document.addEventListener("DOMContentLoaded", hide, { once: true });
  });
}

/** The project's device settings (phone or desktop) for contexts a test opens itself. */
export function deviceOptions(testInfo: TestInfo): BrowserContextOptions {
  const use = testInfo.project.use;
  return {
    baseURL: use.baseURL,
    viewport: use.viewport,
    userAgent: use.userAgent,
    deviceScaleFactor: use.deviceScaleFactor,
    isMobile: use.isMobile,
    hasTouch: use.hasTouch,
    locale: use.locale,
    timezoneId: use.timezoneId,
  };
}

/** A unique homeowner for one test run, on a domain that never receives mail. */
export function newCustomer(tag: string) {
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    name: `E2E ${tag} ${id}`,
    firstName: "E2E",
    email: `e2e-${tag}-${id}@example.com`,
    phone: "(614) 555-0177",
    postalCode: "43215",
    address: `${100 + Math.floor(Math.random() * 800)} Test Lane, Columbus, OH 43215`,
  };
}

export type Customer = ReturnType<typeof newCustomer>;

interface WorkerFixtures {
  /** Path of a storage state signed in as the demo contractor; one sign-in per worker. */
  contractorState: string;
  /** Path of the demo business's Instagram bio link, e.g. "/l/q56xs9j". */
  bioLinkPath: string;
}

interface TestFixtures {
  problems: Problems;
  /** A page signed in as the demo contractor, in a context of its own. */
  contractor: Page;
  /** Opens a fresh, signed-out context with the project's device settings. */
  newVisitor: () => Promise<Page>;
}

async function openContext(browser: Browser, testInfo: TestInfo, extra: BrowserContextOptions = {}): Promise<BrowserContext> {
  return browser.newContext({ ...deviceOptions(testInfo), ...extra });
}

// The fixture callback is named `provide`, not Playwright's usual `use`, which the React hooks lint rule mistakes for React's use().
export const test = base.extend<TestFixtures, WorkerFixtures>({
  contractorState: [
    async ({ playwright }, provide, workerInfo) => {
      const baseURL = workerInfo.project.use.baseURL;
      if (!baseURL) throw new Error("playwright.config.ts must set use.baseURL");
      // Kept between workers and runs: sign-ins are limited per account (10 per 15 minutes), and a worker
      // restarted after a failure, or a second run straight after the first, would otherwise use them up.
      const file = path.join(import.meta.dirname, ".auth", `demo-${new URL(baseURL).host.replace(/[^a-z0-9]+/gi, "-")}.json`);
      if (fs.existsSync(file)) {
        const saved = await playwright.request.newContext({ baseURL, storageState: file });
        const check = await saved.get("/app/settings/account", { maxRedirects: 0 });
        await saved.dispose();
        if (check.status() === 200) {
          await provide(file);
          return;
        }
      }
      const request = await playwright.request.newContext({ baseURL });
      // The login route checks that a JSON POST comes from the app's own origin, as a browser would send it.
      const res = await request.post("/api/auth/login", {
        data: { email: DEMO.email, password: DEMO.password },
        headers: { Origin: new URL(baseURL).origin },
      });
      if (!res.ok()) throw new Error(`Demo sign-in failed (${res.status()}): ${(await res.text()).slice(0, 300)}. Is the demo data loaded (npm run seed:demo)?`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      await request.storageState({ path: file });
      await request.dispose();
      await provide(file);
    },
    { scope: "worker" },
  ],

  bioLinkPath: [
    async ({ browser, contractorState }, provide, workerInfo) => {
      const context = await browser.newContext({ baseURL: workerInfo.project.use.baseURL, storageState: contractorState });
      const page = await context.newPage();
      await page.goto("/app/settings/form");
      // Each row holds the platform name and its short link; the copy button's group names the platform.
      const row = page.getByRole("listitem").filter({ has: page.getByRole("group", { name: "Instagram link" }) });
      const text = await row.innerText();
      await context.close();
      const match = /\/l\/([A-Za-z0-9_-]+)/.exec(text);
      if (!match) throw new Error(`No Instagram bio link on the quote form settings page: ${text}`);
      await provide(`/l/${match[1]}`);
    },
    { scope: "worker" },
  ],

  problems: [
    async ({ page }, provide, testInfo) => {
      const problems = new Problems();
      problems.watch(page, "page");
      await provide(problems);
      // Only judged when the test itself passed: a failing step usually leaves follow-on errors that would bury the real cause.
      if (testInfo.status === testInfo.expectedStatus) expect(problems.items, "console errors, page errors or failed requests").toEqual([]);
    },
    // Automatic: every test is held to a clean console, whether or not it names the fixture.
    { auto: true },
  ],

  contractor: async ({ browser, contractorState, problems }, provide, testInfo) => {
    const context = await openContext(browser, testInfo, { storageState: contractorState });
    const page = await context.newPage();
    problems.watch(page, "contractor");
    await provide(page);
    await context.close();
  },

  newVisitor: async ({ browser, problems }, provide, testInfo) => {
    const contexts: BrowserContext[] = [];
    await provide(async () => {
      const context = await openContext(browser, testInfo);
      contexts.push(context);
      const page = await context.newPage();
      problems.watch(page, `visitor ${contexts.length}`);
      return page;
    });
    for (const context of contexts) await context.close();
  },
});

export { expect };
