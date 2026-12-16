import { expect, test } from "./fixtures";
import { dialog } from "./flows";

test.describe("Ads", () => {
  test("gallery, one ad in another format, and a simulated post", async ({ contractor: page }) => {
    await page.goto("/app/ads");
    await expect(page.getByRole("heading", { name: "Ads", level: 1 })).toBeVisible();
    const gallery = page.getByRole("list", { name: /^Image ads in / }).first();
    await expect(gallery).toBeVisible();
    // Every thumbnail in the first campaign actually loads.
    const thumbs = gallery.locator("img");
    await expect(thumbs.first()).toBeVisible();
    await expect.poll(() => thumbs.evaluateAll((imgs) => imgs.filter((img) => !(img as HTMLImageElement).complete || (img as HTMLImageElement).naturalWidth === 0).length)).toBe(0);

    const open = gallery.getByRole("link", { name: /^Open ad: / }).first();
    await open.click();
    await page.waitForURL(/\/app\/ads\/crv_/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const title = (await page.getByRole("heading", { level: 1 }).innerText()).trim();
    expect(title.length).toBeGreaterThan(0);

    // Switching formats: each shape shows its own rendition (made on first request, then kept).
    const shapes = page.getByRole("tablist", { name: "Ad shape" });
    for (const name of ["Square", "Story 9:16", "Feed 4:5"]) {
      await shapes.getByRole("tab", { name }).click();
      await expect(shapes.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
      const image = page.getByRole("img", { name: `${title}, ${name}` });
      await expect(image).toBeVisible({ timeout: 60_000 });
      await expect.poll(() => image.evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0), { timeout: 30_000 }).toBe(true);
      await expect(page.getByRole("link", { name: `Download ${name}` })).toBeVisible();
    }
    const [width, height] = await page.getByRole("img", { name: `${title}, Feed 4:5` }).evaluate((img) => [(img as HTMLImageElement).naturalWidth, (img as HTMLImageElement).naturalHeight]);
    expect(height / width).toBeCloseTo(1350 / 1080, 2);

    // Publishing in demo mode records a simulated post, labelled as such.
    await page.getByRole("button", { name: "Post this ad" }).click();
    const publish = dialog(page, "Post this ad");
    await expect(publish.getByText("Simulated post", { exact: true })).toBeVisible();
    const platforms = publish.getByRole("group", { name: "Where to post" }).getByRole("checkbox");
    await expect(platforms.first()).toBeVisible();
    // One platform is enough to prove the path, and keeps repeated runs from filling every account's calendar.
    const count = await platforms.count();
    for (let i = 0; i < count; i++) await platforms.nth(i).setChecked(i === 0);
    await expect(publish.getByRole("tablist", { name: "When to post" }).getByRole("tab", { name: "Post now" })).toHaveAttribute("aria-selected", "true");
    const created = page.waitForResponse((r) => r.url().endsWith("/api/app/posts") && r.request().method() === "POST");
    await publish.getByRole("button", { name: "Post now to 1" }).click();
    const reply = await created;
    expect(reply.status()).toBe(200);
    const { post } = (await reply.json()) as { post: { id: string } };
    const result = dialog(page, "Your post");
    await expect(result.getByText("Simulated post recorded")).toBeVisible({ timeout: 30_000 });
    await expect(result.getByText("Simulated: nothing appeared on social media.")).toBeVisible();
    await result.getByRole("button", { name: "Done" }).click();

    await page.goto("/app/ads/posts");
    const item = page.locator(`[id="post-${post.id}"]`);
    await expect(item).toBeVisible();
    // The post's own badge comes first; each platform's result line may repeat it.
    await expect(item.getByText("Simulated", { exact: true }).first()).toBeVisible();
  });
});
