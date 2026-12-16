import { expect, newCustomer, test } from "./fixtures";
import { BATHROOM, bookFirstWindow, dialog, requestQuote } from "./flows";

const RANGE = /\$\d[\d,]* – \$\d[\d,]*/;

test.describe("Contractor", () => {
  test("works a new request from Leads to won, and sees the visit in Jobs", async ({ page, contractor, bioLinkPath }) => {
    // The homeowner's side, in its own signed-out context: a request from the Instagram bio link, then a booked visit.
    const customer = newCustomer("pro");
    const { estimatePath } = await requestQuote(page, { entry: bioLinkPath, customer, service: BATHROOM });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/here is your estimate/, { timeout: 30_000 });
    const slot = await bookFirstWindow(page, customer);
    const managePath = await page.getByRole("link", { name: "Change or cancel" }).getAttribute("href");
    expect(managePath).toMatch(/^\/b\//);

    try {
      // Leads: the request with where it came from, its estimate and its booking.
      await contractor.goto("/app/leads");
      const search = contractor.getByRole("searchbox", { name: "Search requests" });
      await search.fill(customer.email);
      await search.press("Enter");
      await contractor.waitForURL(/[?&]q=/);
      const row = contractor.getByRole("link", { name: new RegExp(customer.name) });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText("Instagram");
      await expect(row).toContainText(BATHROOM.name);
      await expect(row).toContainText(RANGE);
      await expect(row).toContainText(slot.day.replace(/^\w+, /, ""));
      await row.click();

      // The lead page.
      await expect(contractor.getByRole("heading", { level: 1, name: customer.name })).toBeVisible();
      await expect(contractor.getByText(/from Instagram/)).toBeVisible();
      const estimate = contractor.locator("#estimate");
      await expect(estimate.getByText("Version 1, ", { exact: false })).toBeVisible();
      await expect(estimate.getByText("Sent", { exact: true })).toBeVisible();
      const aside = contractor.getByRole("complementary", { name: "Appointment, outcome and notes" });
      await expect(aside.getByText(slot.day.replace(/^\w+, /, ""), { exact: false }).first()).toBeVisible();
      await expect(aside.getByText(customer.address.split(",")[0], { exact: false }).first()).toBeVisible();

      const activity = contractor.getByRole("list").filter({ has: contractor.getByText("Request received") });
      const estimateEmails = activity.getByRole("button", { name: /^Estimate emailed to the customer/ });
      await expect(estimateEmails).toHaveCount(1);

      // Edit the estimate: one line item, a new range.
      await estimate.getByRole("button", { name: "Edit", exact: true }).click();
      const editor = dialog(contractor, "Edit the estimate");
      await expect(editor).toBeVisible();
      await editor.getByLabel("Low, per unit").first().fill("11000");
      await editor.getByLabel("High, per unit").first().fill("19000");
      await editor.getByLabel("Message to the customer").fill("Thanks for the details. This covers a full remodel with mid-range finishes.");
      const saved = contractor.waitForResponse((r) => /\/api\/app\/leads\/[^/]+\/estimate$/.test(r.url()) && r.request().method() !== "GET");
      await editor.getByRole("button", { name: "Save estimate" }).click();
      expect((await saved).status()).toBe(200);
      await expect(editor).toBeHidden();
      await expect(estimate.getByText("Not sent yet")).toBeVisible();
      await expect(estimate.getByText("Version 2, written by you")).toBeVisible();

      // Send it.
      await estimate.getByRole("button", { name: "Send to customer" }).click();
      const confirm = dialog(contractor, /^Send the estimate to /);
      await expect(confirm).toContainText(customer.email);
      const sent = contractor.waitForResponse((r) => r.url().endsWith("/estimate/send") && r.request().method() === "POST");
      await confirm.getByRole("button", { name: "Send estimate" }).click();
      expect((await sent).status()).toBe(200);
      await expect(confirm).toBeHidden();
      await expect(estimate.getByText("Sent", { exact: true })).toBeVisible();
      // The second estimate email is stored once the email job has run; the page shows it after a reload.
      await expect(async () => {
        await contractor.reload();
        await expect(estimateEmails).toHaveCount(2, { timeout: 1_000 });
      }).toPass({ timeout: 30_000 });
      await expect(estimateEmails.first()).toContainText(/\$11,000 – \$19,000/);

      // The customer's page shows the new figures.
      const customerView = await page.context().newPage();
      await customerView.goto(estimatePath);
      await expect(customerView.getByText("$11,000 – $19,000").first()).toBeVisible();
      await customerView.close();

      // Mark it won with the job value.
      await contractor.getByRole("button", { name: "Mark as won" }).click();
      const won = dialog(contractor, /^You got the job from /);
      await won.getByLabel("Job value").fill("15250");
      await won.getByRole("button", { name: "Mark as won" }).click();
      await expect(won).toBeHidden();
      await expect(aside.getByText("Won: $15,250 job")).toBeVisible();

      // Jobs: the booked visit is on the agenda.
      await contractor.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Jobs" }).click();
      await contractor.waitForURL(/\/app\/jobs$/);
      const visit = contractor.getByRole("article", { name: new RegExp(`^${customer.name}, `) });
      await expect(visit).toBeVisible();
      await expect(visit).toContainText(slot.time);
      await expect(visit.getByRole("link", { name: customer.name })).toHaveAttribute("href", /\/app\/leads\/led_/);
    } finally {
      // Frees the window again so repeated runs never use up the demo calendar.
      const cancel = await page.request.post(`/api/public/bookings/${managePath!.split("/").pop()}/cancel`, { data: {}, headers: { Origin: new URL(page.url()).origin } });
      expect(cancel.status()).toBe(200);
    }
  });
});
