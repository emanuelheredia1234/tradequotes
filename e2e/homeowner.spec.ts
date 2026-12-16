import { DEMO, expect, newCustomer, test } from "./fixtures";
import { BATHROOM, bookFirstWindow, bookingSection, dialog, requestQuote } from "./flows";

/** "$10,000 – $18,000" as rendered (en dash between figures, any whitespace). */
const RANGE = /\$\d[\d,]* – \$\d[\d,]*/;
const clean = (text: string) => text.replace(/\s+/g, " ").trim();

test.describe("Homeowner", () => {
  test("requests a priced estimate from a tracked link, books, reschedules and cancels", async ({ page, bioLinkPath }) => {
    const customer = newCustomer("home");
    await requestQuote(page, { entry: bioLinkPath, customer, service: BATHROOM, photo: true });

    // The estimate itself: an online price range, labelled as such.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/here is your estimate/, { timeout: 30_000 });
    const price = page.getByRole("heading", { name: /online estimate/i }).locator("xpath=following-sibling::p[1]");
    await expect(price).toHaveText(RANGE);
    await expect(page.getByText(`${DEMO.owner} confirms the exact price after a visit`)).toBeVisible();
    await expect(page.getByText("1 photo shared so far.")).toBeVisible();

    // Choosing another option updates the range to that option's and records the interest.
    const options = page.getByRole("group", { name: "Choose an option" });
    // Pinned by value: a "not checked" locator would move on to another option once this one is checked.
    const value = await options.getByRole("radio", { checked: false }).first().getAttribute("value");
    const other = options.locator(`input[type=radio][value="${value}"]`);
    const card = other.locator("xpath=ancestor::label[1]");
    const optionRange = clean(await card.innerText()).match(RANGE)?.[0];
    expect(optionRange).toBeTruthy();
    const saved = page.waitForResponse((r) => r.url().endsWith("/tier") && r.request().method() === "POST");
    await card.click();
    expect((await saved).status()).toBe(200);
    await expect(other).toBeChecked();
    await expect(options.getByText("will see that you are interested in this option")).toBeVisible();
    await expect(price).toHaveText(optionRange!);

    // Booking the first offered window.
    const slot = await bookFirstWindow(page, customer);
    await expect(bookingSection(page).getByText(slot.day)).toBeVisible();

    // The confirmation leads to the page that manages the appointment.
    await bookingSection(page).getByRole("link", { name: "Change or cancel" }).click();
    await page.waitForURL(/\/b\//);
    await expect(page.getByRole("heading", { name: "Your appointment", level: 1 })).toBeVisible();
    const when = page.getByRole("definition").first();
    const before = clean(await when.innerText());
    expect(before).toContain(slot.day);

    // Reschedule to another open window.
    await page.getByRole("button", { name: "Change the time" }).click();
    await expect(page.getByRole("heading", { name: "Pick a new time" })).toBeVisible();
    const others = page.getByRole("button", { name: /Arrives / }).filter({ hasNotText: "Your current time" });
    // The picker opens on the current day; when that day has no other open window, the next day does.
    await expect(page.getByRole("button", { name: /Your current time/ })).toBeVisible();
    if ((await others.count()) === 0) await page.getByRole("group", { name: "Day" }).getByRole("button", { pressed: false }).first().click();
    const target = others.first();
    await target.click();
    await expect(target).toHaveAttribute("aria-pressed", "true");
    const moved = page.waitForResponse((r) => r.url().endsWith("/reschedule") && r.request().method() === "POST");
    await page.getByRole("button", { name: /^Move to / }).click();
    expect((await moved).status()).toBe(200);
    await expect(page.getByText(/^Done\. Your .+ is now .+\. We emailed you the new time\.$/)).toBeVisible();
    await expect(when).not.toHaveText(before);

    // Cancel it.
    await page.getByRole("button", { name: "Cancel appointment" }).click();
    const confirm = dialog(page, /^Cancel your /);
    await expect(confirm).toBeVisible();
    await confirm.getByLabel("Reason").fill("Testing the flow");
    const canceled = page.waitForResponse((r) => r.url().endsWith("/cancel") && r.request().method() === "POST");
    await confirm.getByRole("button", { name: "Cancel appointment" }).click();
    expect((await canceled).status()).toBe(200);
    await expect(page.getByRole("heading", { name: /is canceled$/ })).toBeVisible();

    // The estimate offers booking again.
    await page.getByRole("link", { name: "Pick a new time" }).click();
    await expect(bookingSection(page).getByText("Soonest open times")).toBeVisible();
  });

  test("asks for something that is not in the price book and can still book", async ({ page }) => {
    const customer = newCustomer("other");
    await requestQuote(page, { entry: `/q/${DEMO.slug}`, customer, service: { other: "Porch steps rebuild" } });

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/we have your request/, { timeout: 30_000 });
    await expect(page.getByRole("heading", { name: `${DEMO.owner} will email your exact estimate` })).toBeVisible();
    await expect(page.getByText("Porch steps rebuild")).toBeVisible();
    await expect(page.getByText(RANGE)).toHaveCount(0);
    await expect(page.getByText("You can already pick a time for a visit.")).toBeVisible();
    const booking = bookingSection(page);
    await expect(booking).toBeVisible();
    await expect(booking.getByRole("button", { name: /Arrives / }).first()).toBeVisible();
  });
});
