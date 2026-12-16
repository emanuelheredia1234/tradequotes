import type { Page } from "@playwright/test";
import { DEMO, expect, newCustomer, test, type Customer } from "./fixtures";
import { BATHROOM, dialog, requestQuote } from "./flows";

/** A fresh request, then the unsubscribe link from its stored estimate email, read from the lead's activity. */
async function estimateEmailUnsubscribePath(page: Page, contractor: Page, customer: Customer): Promise<string> {
  await requestQuote(page, { entry: `/q/${DEMO.slug}`, customer, service: BATHROOM });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/here is your estimate/, { timeout: 30_000 });

  await contractor.goto(`/app/leads?tab=all&q=${encodeURIComponent(customer.email)}`);
  await contractor.getByRole("link", { name: new RegExp(customer.name) }).click();
  await expect(contractor.getByRole("heading", { level: 1, name: customer.name })).toBeVisible();
  const emailItem = contractor.getByRole("button", { name: /^Estimate emailed to the customer/ });
  // The email is written by a background job right after the request; reload until it is listed.
  await expect(async () => {
    await contractor.reload();
    await expect(emailItem).toHaveCount(1, { timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await emailItem.click();
  const preview = dialog(contractor, /^Your Bathroom Remodel estimate from /);
  await expect(preview.getByText(`To ${customer.email}`)).toBeVisible();
  const href = await preview.frameLocator("iframe").getByRole("link", { name: "Unsubscribe" }).getAttribute("href");
  expect(href).toMatch(/\/u\/[^/?#]+$/);
  await contractor.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  // Emails carry the public address (APP_URL); the path is what matters on this server.
  return new URL(href!).pathname;
}

async function unsubscribe(page: Page, path: string): Promise<void> {
  const posted = page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() === "POST");
  await page.getByRole("button", { name: "Unsubscribe" }).click();
  expect((await posted).status()).toBe(200);
  await expect(page.getByRole("status")).toContainText("You are unsubscribed");
}

test.describe("Unsubscribe", () => {
  test("the link in the estimate email unsubscribes, and a repeat is harmless", async ({ page, contractor }) => {
    const customer = newCustomer("unsub");
    const path = await estimateEmailUnsubscribePath(page, contractor, customer);

    // Opening the link changes nothing by itself (mail scanners open links): it shows a page with a button.
    await page.goto(path);
    await expect(page).toHaveURL(/\/unsubscribe\//);
    await expect(page.getByRole("heading", { name: `Unsubscribe from ${DEMO.name} emails` })).toBeVisible();
    await expect(page.getByText(`${customer.email.slice(0, 1)}•••@example.com`)).toBeVisible();
    await contractor.reload();
    await expect(contractor.getByText("The customer unsubscribed.")).toHaveCount(0);

    await unsubscribe(page, path);

    // Doing it again (a second tap, or the mail app's one-click button) is fine.
    await page.reload();
    await unsubscribe(page, path);

    // The contractor's follow-up sequence for this customer has stopped.
    await contractor.reload();
    await expect(contractor.getByText("Stopped. The customer unsubscribed.")).toBeVisible();
  });
});
