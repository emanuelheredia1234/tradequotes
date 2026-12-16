import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { DEMO, expect, type Customer } from "./fixtures";

/** Faster submissions are dropped as automated (server-side rule); the form must have been open this long. */
const HUMAN_DELAY_MS = 3_000;

export const PHOTO = path.join(import.meta.dirname, "fixtures", "bathroom.jpg");

/** A priced service in the demo price book, with an answer for each of its required questions. */
export const BATHROOM = {
  name: "Bathroom Remodel",
  answers: [
    { question: "Which bathroom is it?", option: "Standard full bath (about 5 x 8 ft)" },
    { question: "How much work do you have in mind?", option: "Full remodel down to the studs, same layout" },
    { question: "What level of finishes are you thinking?", option: "Mid-range" },
  ],
};

export interface QuoteRequest {
  /** Path the homeowner opens first: a tracked link or the quote page itself. */
  entry: string;
  customer: Customer;
  /** "other" picks "Something else" and describes the job in the customer's own words. */
  service: typeof BATHROOM | { other: string };
  photo?: boolean;
}

/**
 * Picks `option` in the question group `legend`. The radio itself is visually
 * hidden under a card, so the card's text is what a person taps.
 */
export async function pick(page: Page, legend: string, option: string): Promise<void> {
  const group = page.getByRole("group", { name: legend });
  await group.getByText(option, { exact: true }).click();
  await expect(group.getByRole("radio", { name: option, exact: true })).toBeChecked();
}

/**
 * Fills the three-step quote form as a homeowner would and submits it.
 * Resolves on the estimate page.
 */
export async function requestQuote(page: Page, req: QuoteRequest): Promise<{ estimatePath: string }> {
  await page.goto(req.entry);
  await expect(page).toHaveURL(new RegExp(`/q/${DEMO.slug}`));
  const openedAt = Date.now();
  await expect(page.getByRole("heading", { name: "What do you need?" })).toBeVisible();

  // Step 1: the service and its questions.
  if ("other" in req.service) {
    await page.getByRole("button", { name: /^Something else/ }).click();
    await page.getByLabel("What do you need done?").fill(req.service.other);
  } else {
    await page.getByRole("button", { name: new RegExp(`^${req.service.name}\\b`) }).click();
    await expect(page.getByText("Your project")).toBeVisible();
    for (const { question, option } of req.service.answers) await pick(page, question, option);
  }
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 2: where, when, photos and a description.
  await expect(page.getByRole("heading", { name: "Where and when?" })).toBeVisible();
  await page.getByLabel("ZIP code").fill(req.customer.postalCode);
  await pick(page, "When would you like it done?", "Within 2 weeks");
  if (req.photo) {
    await page.locator("#photos").setInputFiles(PHOTO);
    // The picker announces progress for screen readers; it is the signal that the upload finished.
    await expect(page.getByText("1 of 1 photos uploaded.")).toBeAttached();
  }
  const description = "other" in req.service ? "Rebuild the back porch steps, about six steps, wood is soft in places." : "Old tile is cracked around the tub.";
  await page.getByLabel(/Describe the job|Anything else we should know\?/).fill(description);
  await page.getByRole("button", { name: "Continue" }).click();

  // Step 3: contact details.
  await expect(page.getByRole("heading", { name: "Where should we send your estimate?" })).toBeVisible();
  await page.getByLabel("Your name").fill(req.customer.name);
  await page.getByLabel("Email").fill(req.customer.email);
  await page.getByLabel("Phone").fill(req.customer.phone);

  const remaining = HUMAN_DELAY_MS + 500 - (Date.now() - openedAt);
  // The one deliberate pause in the suite: the server drops requests sent sooner than a person could fill the form.
  if (remaining > 0) await page.waitForTimeout(remaining);

  const submitted = page.waitForResponse((r) => r.url().endsWith("/api/public/leads") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Get my estimate" }).click();
  const response = await submitted;
  if (response.status() === 429) {
    // The cap of 60 requests per business per hour (leads/intake.ts) holds on the dev server too, and each
    // full run adds eight. Say so plainly rather than as a bare status mismatch: the fix is to wait, not to debug.
    throw new Error(
      `The demo business has reached its hourly cap on quote requests (earlier runs in the last hour). Retry in ${response.headers()["retry-after"] ?? "a few"} seconds.`,
    );
  }
  expect(response.status(), "quote request accepted").toBe(200);
  // The page moves on by itself, so the response body is gone by now; where it lands says the same thing.
  await page.waitForURL((url) => url.pathname.startsWith("/e/") || url.searchParams.has("sent"));
  const estimatePath = new URL(page.url()).pathname;
  expect(estimatePath, "a real request lands on its estimate; one dropped as automated lands back on the quote page").toMatch(/^\/e\//);
  return { estimatePath };
}

/** The booking card on the estimate page. */
export function bookingSection(page: Page): Locator {
  return page.getByRole("region", { name: /^(Book your|Your) / });
}

/** Books the first offered arrival window from the estimate page. Returns the chosen window as shown ("Thu, Dec 17" / "8–10 am"). */
export async function bookFirstWindow(page: Page, customer: Customer): Promise<{ day: string; time: string }> {
  const booking = bookingSection(page);
  await expect(booking.getByText("Soonest open times")).toBeVisible();
  const first = booking.getByRole("button", { name: /Arrives / }).first();
  const label = (await first.innerText()).split("\n").map((s) => s.trim()).filter(Boolean);
  const day = label[0];
  const time = (label.find((s) => s.startsWith("Arrives ")) ?? "").replace(/^Arrives /, "");
  await first.click();

  await booking.getByLabel("Street address").fill(customer.address);
  await expect(booking.getByLabel("Phone")).toHaveValue(/\S/);
  const booked = page.waitForResponse((r) => /\/api\/public\/leads\/[^/]+\/booking$/.test(r.url()) && r.request().method() === "POST");
  await booking.getByRole("button", { name: "Confirm this time" }).click();
  expect((await booked).status()).toBe(200);
  await expect(booking.getByText(/ booked$/)).toBeVisible();
  await expect(booking.getByText(customer.address)).toBeVisible();
  return { day, time };
}

/**
 * An open dialog by its title. Matched on the heading inside rather than the
 * dialog's accessible name, which the shared Dialog does not set.
 */
export function dialog(page: Page, title: string | RegExp): Locator {
  return page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: title }) });
}
