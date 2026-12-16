import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Email } from "@/server/db/schema";
import { PermanentJobError, drainJobs } from "@/server/jobs/queue";
import { deliverEmail, fromHeader, markEmailFailed, queueEmail } from "@/server/email/send";
import { suppress } from "@/server/email/unsubscribe";
import type { OutgoingEmail } from "@/server/email/types";
import { ONE_CLICK_HEADERS, outgoing, resetEmailTables, seedBusiness, seedLead, setEnv } from "./fixtures";

const ENV_KEYS = { RESEND_API_KEY: undefined, SMTP_URL: undefined, EMAIL_FROM: undefined };

async function emailRow(id: string): Promise<Email> {
  const db = await getDb();
  const [row] = await db.select().from(schema.emails).where(eq(schema.emails.id, id));
  return row;
}

async function queued(overrides: Partial<OutgoingEmail> = {}): Promise<string> {
  const id = await queueEmail(outgoing(overrides));
  if (!id) throw new Error("expected the email to be queued");
  return id;
}

interface Call {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

/** Replaces fetch with a stub that answers every request the same way and records what was sent. */
function stubResend(status: number, payload: unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
  });
  return calls;
}

beforeEach(async () => {
  setEnv(ENV_KEYS);
  await resetEmailTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
  setEnv(ENV_KEYS);
});

afterAll(async () => {
  await closeDb();
});

describe("fromHeader", () => {
  it("puts the sender's name on the configured address", () => {
    expect(fromHeader("Summit Ridge Roofing", "TradeQuotes <quotes@mail.example.com>")).toBe("Summit Ridge Roofing <quotes@mail.example.com>");
    expect(fromHeader("Summit Ridge Roofing", "quotes@mail.example.com")).toBe("Summit Ridge Roofing <quotes@mail.example.com>");
  });

  it("quotes names that contain address punctuation", () => {
    expect(fromHeader("Smith, Jones & Co.", "TradeQuotes <quotes@mail.example.com>")).toBe('"Smith, Jones & Co." <quotes@mail.example.com>');
  });

  it("drops direction overrides that would make the name display as someone else's", () => {
    expect(fromHeader("Acme\u202eGnifooR\u202c Roofing", "quotes@mail.example.com")).toBe("AcmeGnifooR Roofing <quotes@mail.example.com>");
  });

  it("keeps accented and non-Latin names as they are, for the provider to encode", () => {
    expect(fromHeader("José's Café Plomería", "quotes@mail.example.com")).toBe("José's Café Plomería <quotes@mail.example.com>");
    expect(fromHeader("Müller, GmbH", "quotes@mail.example.com")).toBe('"Müller, GmbH" <quotes@mail.example.com>');
  });

  it("cannot be used to add a second address or another header", () => {
    const from = fromHeader('Evil" <attacker@example.com>\r\nBcc: victim@example.com', "TradeQuotes <quotes@mail.example.com>");
    expect(from).not.toMatch(/[\r\n]/);
    expect(from.match(/</g)).toHaveLength(1);
    expect(from.endsWith(" <quotes@mail.example.com>")).toBe(true);
    // What is left of the name is quoted, so the stray address inside it is display text only.
    expect(from.startsWith('"Evil attacker@example.com Bcc: victim@example.com"')).toBe(true);
  });

  it("falls back to the bare address when there is no name", () => {
    expect(fromHeader("  ", "TradeQuotes <quotes@mail.example.com>")).toBe("quotes@mail.example.com");
  });
});

describe("queueEmail", () => {
  it("stores the email as queued and schedules its delivery", async () => {
    setEnv({ EMAIL_FROM: "TradeQuotes <quotes@mail.example.com>" });
    const attachment = { filename: "visit.ics", contentType: "text/calendar", contentBase64: "QkVHSU46VkNBTEVOREFS" };
    const id = await queued({ businessId: "biz_1", leadId: "led_1", attachments: [attachment], headers: { "List-Unsubscribe": "<https://example.com/u/x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }, dedupeKey: "estimate:est_1" });

    expect(await emailRow(id)).toMatchObject({
      status: "queued",
      kind: "estimate_ready",
      toEmail: "dana@example.com",
      fromEmail: "Summit Ridge Roofing <quotes@mail.example.com>",
      replyTo: "maria@summitridge.example",
      subject: "Your estimate",
      html: "<p>Hello</p>",
      text: "Hello",
      attachments: [attachment],
      headers: { "List-Unsubscribe": "<https://example.com/u/x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      businessId: "biz_1",
      leadId: "led_1",
      dedupeKey: "estimate:est_1",
      provider: null,
      sentAt: null,
    });
    const db = await getDb();
    const jobs = await db.select().from(schema.jobs);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ type: "email.send", payload: { emailId: id }, status: "queued", maxAttempts: 5, businessId: "biz_1" });
  });

  it("stores nothing and sends nothing for a dedupe key that was already used", async () => {
    const first = await queueEmail(outgoing({ dedupeKey: "followup:led_1:2" }));
    const second = await queueEmail(outgoing({ dedupeKey: "followup:led_1:2", rendered: { subject: "Again", preheader: "", html: "", text: "" } }));
    expect(first).toEqual(expect.any(String));
    expect(second).toBeNull();
    const db = await getDb();
    expect(await db.select().from(schema.emails)).toHaveLength(1);
    expect(await db.select().from(schema.jobs)).toHaveLength(1);
    expect((await emailRow(first as string)).subject).toBe("Your estimate");
  });

  it("treats emails without a dedupe key as separate emails", async () => {
    expect(await queued()).not.toBe(await queued());
  });

  it("is undone together with the caller's transaction", async () => {
    const db = await getDb();
    await expect(
      db.transaction(async (tx) => {
        await queueEmail(outgoing({ dedupeKey: "estimate:est_2" }), tx);
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    expect(await db.select().from(schema.emails)).toHaveLength(0);
    expect(await db.select().from(schema.jobs)).toHaveLength(0);
    // The key is free again, so the caller's retry can send the email.
    expect(await queueEmail(outgoing({ dedupeKey: "estimate:est_2" }))).toEqual(expect.any(String));
  });

  it("flattens a header value so it cannot carry a second header", async () => {
    const id = await queued({ headers: { ...ONE_CLICK_HEADERS, "X-Entity-Ref-ID": "est_1\r\nBcc: victim@example.com" } });
    expect((await emailRow(id)).headers["X-Entity-Ref-ID"]).toBe("est_1 Bcc: victim@example.com");
    await expect(queueEmail(outgoing({ headers: { ...ONE_CLICK_HEADERS, "X-Bad\r\nBcc": "victim@example.com" } }))).rejects.toThrow(/Invalid email header name/);
  });

  it("refuses an opt-out email whose one-click header was broken by a line break", async () => {
    await expect(queueEmail(outgoing({ headers: { ...ONE_CLICK_HEADERS, "List-Unsubscribe": "<https://example.com/u/x>\r\nBcc: victim@example.com" } }))).rejects.toThrow(
      /List-Unsubscribe/,
    );
  });

  it.each(["Bcc", "cc", "To", "From", "Reply-To", "Subject", "Content-Type"])("refuses to set the %s header through extra headers", async (name) => {
    await expect(queueEmail(outgoing({ headers: { ...ONE_CLICK_HEADERS, [name]: "victim@example.com" } }))).rejects.toThrow(/cannot be set through extra headers/);
    const db = await getDb();
    expect(await db.select().from(schema.emails)).toHaveLength(0);
  });

  it.each(["dana@example.com, victim@example.com", "Dana <dana@example.com>", "dana@example.com\r\nBcc: victim@example.com", "not an address", ""])(
    "refuses a recipient that is not one plain address: %j",
    async (to) => {
      await expect(queueEmail(outgoing({ to }))).rejects.toThrow(/single address/);
    },
  );

  it("refuses a reply address that would route replies somewhere else, and accepts none at all", async () => {
    await expect(queueEmail(outgoing({ replyTo: "maria@summitridge.example, attacker@example.com" }))).rejects.toThrow(/single address/);
    const id = await queued({ replyTo: "   " });
    expect((await emailRow(id)).replyTo).toBeNull();
  });

  it("stores a recipient typed with stray spaces as the bare address", async () => {
    const id = await queued({ to: "  dana@example.com ", replyTo: " maria@summitridge.example " });
    expect(await emailRow(id)).toMatchObject({ toEmail: "dana@example.com", replyTo: "maria@summitridge.example" });
  });

  it("queues one email when two requests race with the same dedupe key", async () => {
    const results = await Promise.all([queueEmail(outgoing({ dedupeKey: "estimate:race" })), queueEmail(outgoing({ dedupeKey: "estimate:race" }))]);
    expect(results.filter((id) => id !== null)).toHaveLength(1);
    const db = await getDb();
    expect(await db.select().from(schema.emails)).toHaveLength(1);
    expect(await db.select().from(schema.jobs)).toHaveLength(1);
  });
});

describe("delivery without a provider (log driver)", () => {
  it("marks the email as sent in the outbox without calling anything", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const id = await queued();
    expect(await deliverEmail(id)).toEqual({ status: "sent" });
    const row = await emailRow(id);
    expect(row).toMatchObject({ status: "sent", provider: "log", providerId: null, error: null });
    expect(row.sentAt).toBeInstanceOf(Date);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does nothing the second time", async () => {
    const id = await queued();
    await deliverEmail(id);
    const first = await emailRow(id);
    expect(await deliverEmail(id)).toEqual({ status: "sent" });
    expect((await emailRow(id)).sentAt).toEqual(first.sentAt);
  });

  it("reports an email that no longer exists instead of failing the job", async () => {
    expect(await deliverEmail("eml_missing")).toEqual({ status: "missing" });
  });

  it("is delivered by the job queue", async () => {
    const id = await queued();
    expect(await drainJobs({ types: ["email.send"] })).toBe(1);
    expect((await emailRow(id)).status).toBe("sent");
    const db = await getDb();
    expect((await db.select().from(schema.jobs))[0]).toMatchObject({ status: "succeeded", result: { status: "sent" } });
  });
});

describe("delivery through Resend", () => {
  beforeEach(() => setEnv({ RESEND_API_KEY: "re_test_key", EMAIL_FROM: "TradeQuotes <quotes@mail.example.com>" }));

  it("posts the documented request and records the provider's id", async () => {
    const calls = stubResend(200, { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" });
    const id = await queued({
      attachments: [{ filename: "visit.ics", contentType: "text/calendar", contentBase64: "QkVHSU46VkNBTEVOREFS" }],
      headers: { "List-Unsubscribe": "<https://example.com/u/x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
    expect(await deliverEmail(id)).toEqual({ status: "sent" });

    expect(calls).toHaveLength(1);
    const [{ url, init, body }] = calls;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ Authorization: "Bearer re_test_key", "Content-Type": "application/json", "Idempotency-Key": id });
    expect(body).toEqual({
      from: "Summit Ridge Roofing <quotes@mail.example.com>",
      to: ["dana@example.com"],
      subject: "Your estimate",
      html: "<p>Hello</p>",
      text: "Hello",
      reply_to: "maria@summitridge.example",
      headers: { "List-Unsubscribe": "<https://example.com/u/x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      attachments: [{ filename: "visit.ics", content: "QkVHSU46VkNBTEVOREFS", content_type: "text/calendar" }],
    });
    expect(await emailRow(id)).toMatchObject({ status: "sent", provider: "resend", providerId: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" });
  });

  it("leaves optional fields out of the request when the email has none", async () => {
    const calls = stubResend(200, { id: "abc" });
    // An account email: no reply address and, unlike the opt-out kinds, no unsubscribe headers.
    await deliverEmail(await queued({ kind: "welcome", replyTo: null, headers: {}, businessId: null }));
    expect(Object.keys(calls[0].body).sort()).toEqual(["from", "html", "subject", "text", "to"]);
  });

  it.each([
    [400, "validation_error"],
    [401, "missing_api_key"],
    [403, "validation_error"],
    [409, "invalid_idempotent_request"],
    [422, "missing_required_field"],
  ])("gives up at once on a %i %s", async (status, name) => {
    stubResend(status, { statusCode: status, name, message: "The request was refused." });
    const id = await queued();
    const error = await deliverEmail(id).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(PermanentJobError);
    expect((error as Error).message).toBe(`Resend refused the email (${status} ${name}): The request was refused.`);
    expect(await emailRow(id)).toMatchObject({ status: "queued", error: (error as Error).message });
  });

  it.each([
    [408, "request_timeout"],
    [409, "concurrent_idempotent_requests"],
    [429, "rate_limit_exceeded"],
    [500, "internal_server_error"],
    [503, "service_unavailable"],
  ])("lets the queue retry a %i %s", async (status, name) => {
    stubResend(status, { statusCode: status, name, message: "Try again later." });
    const id = await queued();
    const error = await deliverEmail(id).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentJobError);
    expect((await emailRow(id)).status).toBe("queued");
  });

  it("lets the queue retry when Resend cannot be reached", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const error = await deliverEmail(await queued()).catch((err: unknown) => err);
    expect(error).not.toBeInstanceOf(PermanentJobError);
    expect((error as Error).message).toBe("Could not reach Resend: fetch failed");
  });

  it("copes with an error reply that is not JSON", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>Bad gateway</html>", { status: 502 }));
    const error = await deliverEmail(await queued()).catch((err: unknown) => err);
    expect(error).not.toBeInstanceOf(PermanentJobError);
    expect((error as Error).message).toBe("Resend refused the email (502)");
  });

  it("keeps customer addresses out of the stored error", async () => {
    stubResend(422, { statusCode: 422, name: "validation_error", message: "Invalid `to` field: dana@example.com is not deliverable" });
    const id = await queued();
    await deliverEmail(id).catch(() => undefined);
    const { error } = await emailRow(id);
    expect(error).toContain("[address] is not deliverable");
    expect(error).not.toContain("dana@example.com");
  });

  it("sends a successful email only once, however often the job runs", async () => {
    const calls = stubResend(200, { id: "abc" });
    const id = await queued();
    await deliverEmail(id);
    await deliverEmail(id);
    expect(calls).toHaveLength(1);
  });

  it("is marked failed by the queue after a permanent error, without a second attempt", async () => {
    const calls = stubResend(403, { statusCode: 403, name: "validation_error", message: "The example.com domain is not verified." });
    const id = await queued();
    await drainJobs({ types: ["email.send"] });
    expect(calls).toHaveLength(1);
    expect(await emailRow(id)).toMatchObject({ status: "failed", error: "Resend refused the email (403 validation_error): The example.com domain is not verified.", sentAt: null });
  });
});

describe("markEmailFailed", () => {
  it("records why a queued email was given up on", async () => {
    const id = await queued();
    await markEmailFailed(id, "Mailbox does not exist");
    expect(await emailRow(id)).toMatchObject({ status: "failed", error: "Mailbox does not exist" });
    expect(await deliverEmail(id)).toEqual({ status: "failed" });
  });

  it("never turns a delivered email into a failed one", async () => {
    const id = await queued();
    await deliverEmail(id);
    await markEmailFailed(id, "late failure report");
    expect(await emailRow(id)).toMatchObject({ status: "sent", error: null });
  });
});

describe("suppression", () => {
  const address = "dana@example.com";

  async function deliverTo(overrides: Partial<OutgoingEmail>): Promise<Email> {
    const id = await queued({ to: address, ...overrides });
    await deliverEmail(id);
    return emailRow(id);
  }

  it.each(["estimate_ready", "request_received", "follow_up"] as const)("skips %s for an address that unsubscribed from the business", async (kind) => {
    const business = await seedBusiness();
    await suppress(business.id, address, "unsubscribed");
    expect(await deliverTo({ kind, businessId: business.id })).toMatchObject({ status: "skipped", provider: null, sentAt: null, error: "Not sent: the recipient unsubscribed." });
  });

  it("does not call the provider for a skipped email", async () => {
    setEnv({ RESEND_API_KEY: "re_test_key" });
    const calls = stubResend(200, { id: "abc" });
    const business = await seedBusiness();
    await suppress(business.id, address, "unsubscribed");
    await deliverTo({ businessId: business.id });
    expect(calls).toHaveLength(0);
  });

  it("matches the address whatever its letter case", async () => {
    const business = await seedBusiness();
    await suppress(business.id, "Dana@Example.com", "unsubscribed");
    expect((await deliverTo({ to: "DANA@example.com", businessId: business.id })).status).toBe("skipped");
  });

  it("applies a platform-wide block to every business", async () => {
    const business = await seedBusiness();
    await suppress(null, address, "complaint");
    expect(await deliverTo({ businessId: business.id })).toMatchObject({ status: "skipped", error: "Not sent: the recipient reported earlier email as spam." });
  });

  it("keeps an unsubscribe from one business from silencing another", async () => {
    const [one, other] = [await seedBusiness(), await seedBusiness()];
    await suppress(one.id, address, "unsubscribed");
    expect((await deliverTo({ businessId: other.id })).status).toBe("sent");
  });

  it.each(["booking_confirmed", "booking_canceled", "booking_reminder", "password_reset", "contractor_new_lead"] as const)(
    "still sends the transactional %s to an unsubscribed address",
    async (kind) => {
      const business = await seedBusiness();
      await suppress(business.id, address, "unsubscribed");
      expect((await deliverTo({ kind, businessId: business.id })).status).toBe("sent");
    },
  );

  it('treats "not now" as a pause of the reminders, not of a newly requested estimate', async () => {
    const business = await seedBusiness();
    await suppress(business.id, address, "not_now");
    expect(await deliverTo({ kind: "follow_up", businessId: business.id })).toMatchObject({ status: "skipped", error: 'Not sent: the recipient chose "not now".' });
    expect((await deliverTo({ kind: "estimate_ready", businessId: business.id })).status).toBe("sent");
  });

  it("skips a follow-up when the lead opted out, even without a suppression row", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, address, { emailOptOut: true });
    expect((await deliverTo({ kind: "follow_up", businessId: business.id, leadId: lead.id })).status).toBe("skipped");
    expect((await deliverTo({ kind: "estimate_ready", businessId: business.id, leadId: lead.id })).status).toBe("sent");
  });

  it("skips a follow-up that was queued before the customer booked", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, address);
    const id = await queued({ kind: "follow_up", to: address, businessId: business.id, leadId: lead.id });
    const db = await getDb();
    await db.update(schema.leads).set({ followUpStoppedAt: new Date(), followUpStopReason: "booked" }).where(eq(schema.leads.id, lead.id));
    expect(await deliverEmail(id)).toEqual({ status: "skipped" });
    expect((await emailRow(id)).error).toBe("Not sent: follow-ups for this request were stopped.");
  });

  it("sends a follow-up to a lead that is still deciding", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, address);
    expect((await deliverTo({ kind: "follow_up", businessId: business.id, leadId: lead.id })).status).toBe("sent");
  });
});
