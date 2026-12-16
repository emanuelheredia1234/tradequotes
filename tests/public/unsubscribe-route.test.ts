import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { closeDb, getDb, schema } from "@/server/db/client";
import { suppressionFor, unsubscribeLinks } from "@/server/email/unsubscribe";
import { leadByUnsubscribeToken } from "@/server/leads/view";
import { resetRateLimits } from "@/server/security/rate-limit";
import { sign } from "@/server/security/secret";
import { GET, POST } from "@/app/u/[token]/route";
import { resetEmailTables, seedBusiness, seedLead } from "../email/fixtures";

const ORIGIN = "http://localhost:5000";

function ctx(token: string) {
  return { params: Promise.resolve({ token }) };
}

/** What Gmail sends for its unsubscribe button (RFC 8058): no cookies, a foreign origin, a form body. */
function oneClick(token: string, query = ""): NextRequest {
  return new NextRequest(`${ORIGIN}/u/${token}${query}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://mail.google.com", "x-forwarded-for": "198.51.100.4" },
    body: "List-Unsubscribe=One-Click",
  });
}

async function tokenFor(leadId: string): Promise<string> {
  return (await unsubscribeLinks(leadId)).url.split("/u/")[1];
}

async function reloadLead(id: string) {
  const db = await getDb();
  const [row] = await db.select().from(schema.leads).where(eq(schema.leads.id, id));
  return row;
}

beforeEach(async () => {
  await resetEmailTables();
  resetRateLimits();
});

afterAll(async () => {
  await closeDb();
});

describe("GET /u/[token]", () => {
  it("sends the visitor to the confirmation page and changes nothing", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, "dana@example.com");
    const token = await tokenFor(lead.id);

    const res = await GET(new NextRequest(`${ORIGIN}/u/${token}`), ctx(token));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/unsubscribe/${token}`);
    expect(await suppressionFor(business.id, "dana@example.com")).toBeNull();
    expect((await reloadLead(lead.id)).emailOptOut).toBe(false);
  });

  it("keeps not-now mode on the way to the page", async () => {
    const res = await GET(new NextRequest(`${ORIGIN}/u/abc.def?not_now=1`), ctx("abc.def"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/unsubscribe/abc.def?not_now=1");
  });
});

describe("POST /u/[token]", () => {
  it("unsubscribes on a one-click request and answers in plain text", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, "Dana@Example.com");
    const token = await tokenFor(lead.id);

    const res = await POST(oneClick(token), ctx(token));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(await res.text()).toContain("unsubscribed");
    expect(await suppressionFor(business.id, "dana@example.com")).toBe("unsubscribed");
    const after = await reloadLead(lead.id);
    expect(after.emailOptOut).toBe(true);
    expect(after.followUpStopReason).toBe("unsubscribed");
  });

  it("works for the page's own button too (no special body)", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, "sam@example.com");
    const token = await tokenFor(lead.id);
    const res = await POST(new NextRequest(`${ORIGIN}/u/${token}`, { method: "POST", headers: { origin: ORIGIN } }), ctx(token));
    expect(res.status).toBe(200);
    expect(await suppressionFor(business.id, "sam@example.com")).toBe("unsubscribed");
  });

  it("in not-now mode only stops the reminders", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, "dana@example.com");
    const token = await tokenFor(lead.id);

    const res = await POST(oneClick(token, "?not_now=1"), ctx(token));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("reminders");
    expect(await suppressionFor(business.id, "dana@example.com")).toBe("not_now");
    const after = await reloadLead(lead.id);
    expect(after.emailOptOut).toBe(false);
    expect(after.followUpStopReason).toBe("not_now");
  });

  it("is harmless when repeated, and a later not-now never weakens an unsubscribe", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, "dana@example.com");
    const token = await tokenFor(lead.id);

    for (let i = 0; i < 3; i++) expect((await POST(oneClick(token), ctx(token))).status).toBe(200);
    expect((await POST(oneClick(token, "?not_now=1"), ctx(token))).status).toBe(200);

    const db = await getDb();
    const rows = await db.select().from(schema.emailSuppressions);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ businessId: business.id, email: "dana@example.com", reason: "unsubscribed" });
  });

  it("refuses a tampered token with a 404 and stores nothing", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, "dana@example.com");
    const token = await tokenFor(lead.id);
    const signature = token.split(".")[1];
    const tampered = [`${lead.id}.${(signature[0] === "A" ? "B" : "A") + signature.slice(1)}`, `${lead.id}.${signature.slice(0, -2)}`, lead.id, "nonsense", `${lead.id}.${await sign("ip", lead.id)}`];

    for (const bad of tampered) {
      const res = await POST(oneClick(bad), ctx(bad));
      expect(res.status, bad).toBe(404);
      expect(await res.text()).toContain("no longer valid");
    }
    const db = await getDb();
    expect(await db.select().from(schema.emailSuppressions)).toHaveLength(0);
  });

  it("answers 404 for a valid signature whose lead was deleted", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, "dana@example.com");
    const token = await tokenFor(lead.id);
    const db = await getDb();
    await db.delete(schema.leads).where(eq(schema.leads.id, lead.id));
    expect((await POST(oneClick(token), ctx(token))).status).toBe(404);
  });

  it("only affects the business that sent the email, never another one", async () => {
    const mine = await seedBusiness();
    const theirs = await seedBusiness();
    const myLead = await seedLead(mine.id, "dana@example.com");
    const theirLead = await seedLead(theirs.id, "dana@example.com");

    const token = await tokenFor(myLead.id);
    expect((await POST(oneClick(token), ctx(token))).status).toBe(200);

    expect(await suppressionFor(mine.id, "dana@example.com")).toBe("unsubscribed");
    expect(await suppressionFor(theirs.id, "dana@example.com")).toBeNull();
    expect((await reloadLead(theirLead.id)).emailOptOut).toBe(false);

    // A signature for one lead cannot be moved onto another business's lead.
    const forged = `${theirLead.id}.${token.split(".")[1]}`;
    expect((await POST(oneClick(forged), ctx(forged))).status).toBe(404);
    expect(await suppressionFor(theirs.id, "dana@example.com")).toBeNull();
  });
});

describe("leadByUnsubscribeToken", () => {
  it("returns the lead with its own business", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, "dana@example.com", { status: "spam" });
    const found = await leadByUnsubscribeToken(await tokenFor(lead.id));
    expect(found?.lead.id).toBe(lead.id);
    expect(found?.business.id).toBe(business.id);
  });

  it("returns null for unsigned, oversized or unknown tokens", async () => {
    expect(await leadByUnsubscribeToken("led_x.y")).toBeNull();
    expect(await leadByUnsubscribeToken("a".repeat(500))).toBeNull();
    expect(await leadByUnsubscribeToken(await tokenFor("led_doesNotExist000000000"))).toBeNull();
  });
});
