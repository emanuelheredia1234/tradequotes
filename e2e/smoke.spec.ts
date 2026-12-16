import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

/** Waits until a dashboard or public page has rendered its main heading. */
async function loaded(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.waitForLoadState("load");
}

test.describe("Smoke", () => {
  test("every dashboard page in the navigation loads cleanly", async ({ contractor: page, problems }) => {
    test.setTimeout(240_000);
    await page.goto("/app");
    await loaded(page);

    // The five sections, reached the way a contractor does: by the main navigation (sidebar or bottom bar).
    const main = page.getByRole("navigation", { name: "Main" });
    const sections = await main.getByRole("link").evaluateAll((links) => links.map((a) => (a as HTMLAnchorElement).pathname));
    expect(sections).toEqual(["/app", "/app/leads", "/app/jobs", "/app/ads", "/app/settings"]);

    const visited = new Set<string>();
    const visit = async (path: string, how: () => Promise<void>) => {
      const mark = problems.items.length;
      await how();
      await page.waitForURL((url) => url.pathname === path);
      await loaded(page);
      expect(problems.since(mark), `problems on ${path}`).toEqual([]);
      visited.add(path);
    };

    for (const path of sections) {
      const name = (await main.locator(`a[href="${path}"]`).innerText()).trim();
      await visit(path, () => main.getByRole("link", { name, exact: true }).click());

      // Each section's own tabs (request groups, ads sections, settings sections, upcoming and past jobs).
      const subPaths = await page
        .getByRole("main")
        .getByRole("navigation")
        .getByRole("link")
        .evaluateAll((links) => links.map((a) => (a as HTMLAnchorElement).pathname + (a as HTMLAnchorElement).search));
      for (const sub of new Set(subPaths)) {
        const [subPath] = sub.split("?");
        if (!subPath.startsWith("/app") || visited.has(sub)) continue;
        await visit(subPath, () => page.goto(sub).then(() => undefined));
        visited.add(sub);
      }
    }
    test.info().annotations.push({ type: "pages", description: [...visited].join(" ") });
    // Five sections, plus at least the settings, ads and jobs tabs.
    expect(visited.size).toBeGreaterThan(20);
  });

  test("signed-out dashboard pages send the visitor to sign in", async ({ page }) => {
    for (const path of ["/app", "/app/leads", "/app/jobs", "/app/ads", "/app/settings/business"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login(\?|$)/);
      await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
    }
  });

  test("a signed-out deep link keeps its destination for after sign-in", async ({ page }) => {
    test.fail(true, "Known bug: the /app layout redirects to /login without ?next=, so the page's own next path is lost (see the e2e report). Remove this line once fixed.");
    await page.goto("/app/jobs");
    await expect(page).toHaveURL(/\/login\?next=%2Fapp%2Fjobs$/, { timeout: 5_000 });
  });

  test("the marketing, sign-in and legal pages load cleanly", async ({ page }) => {
    await page.goto("/");
    await loaded(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/\S/);
    await expect(page.getByRole("link", { name: "Start free" }).first()).toBeVisible();

    // Legal pages, from the footer links.
    for (const name of ["Privacy", "Terms"]) {
      await page.goto("/");
      await page.getByRole("contentinfo").getByRole("link", { name, exact: true }).click();
      await page.waitForURL(`**/${name.toLowerCase()}`);
      await loaded(page);
    }

    for (const path of ["/login", "/signup", "/forgot-password"]) {
      await page.goto(path);
      await loaded(page);
    }
  });

  test("public links that do not exist show a friendly page", async ({ page, problems }) => {
    // The 404 itself is the point here.
    problems.allow(/http 404 GET \/(q|e|b|unsubscribe)\//);
    problems.allow(/console: Failed to load resource: the server responded with a status of 404/);
    for (const path of ["/q/no-such-business", "/e/not-a-real-token", "/b/not-a-real-token", "/unsubscribe/not-a-real-token"]) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(404);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }
    // An unknown tracked link goes to the home page rather than an error.
    await page.goto("/l/zzzzzzz");
    await expect(page).toHaveURL(/\/$/);
  });
});
