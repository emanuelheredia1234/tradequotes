import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Lead } from "@/server/db/schema";
import { defaultProfile } from "@/lib/defaults";
import { emailBusiness } from "@/server/email/business";
import { resubscribe, suppress, suppressionFor, unsubscribeLinks, verifyUnsubscribeToken } from "@/server/email/unsubscribe";
import { sign } from "@/server/security/secret";
import { APP, resetEmailTables, seedBusiness, seedLead } from "./fixtures";

async function reload(lead: Lead): Promise<Lead> {
  const db = await getDb();
  const [row] = await db.select().from(schema.leads).where(eq(schema.leads.id, lead.id));
  return row;
}

async function suppressionRows() {
  const db = await getDb();
  return db.select().from(schema.emailSuppressions);
}

beforeEach(resetEmailTables);

afterAll(async () => {
  await closeDb();
});

describe("unsubscribe links", () => {
  const leadId = "led_8sKq2LmN4pRt6VwX0yZaBc";

  it("are signed links on this app, with the one-click headers mail providers ask for", async () => {
    const links = await unsubscribeLinks(leadId);
    expect(links.url).toBe(`${APP}/u/${leadId}.${await sign("unsub", leadId)}`);
    expect(links.notNowUrl).toBe(`${links.url}?not_now=1`);
    expect(links.headers).toEqual({ "List-Unsubscribe": `<${links.url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
  });

  it("verify back to the lead they were made for", async () => {
    const token = (await unsubscribeLinks(leadId)).url.split("/u/")[1];
    expect(await verifyUnsubscribeToken(token)).toBe(leadId);
  });

  it("reject a token whose lead id was swapped", async () => {
    const signature = await sign("unsub", leadId);
    expect(await verifyUnsubscribeToken(`led_someoneElse0000000000.${signature}`)).toBeNull();
  });

  it("reject a token whose signature was altered or cut short", async () => {
    const signature = await sign("unsub", leadId);
    const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
    expect(await verifyUnsubscribeToken(`${leadId}.${flipped}`)).toBeNull();
    expect(await verifyUnsubscribeToken(`${leadId}.${signature.slice(0, -1)}`)).toBeNull();
  });

  it("reject a signature made for another purpose", async () => {
    expect(await verifyUnsubscribeToken(`${leadId}.${await sign("ip", leadId)}`)).toBeNull();
  });

  it("cannot be stretched to another lead by adding to a valid token", async () => {
    const token = (await unsubscribeLinks(leadId)).url.split("/u/")[1];
    expect(await verifyUnsubscribeToken(`${token}.x`)).toBeNull();
    expect(await verifyUnsubscribeToken(`led_other.${token}`)).toBeNull();
    expect(await verifyUnsubscribeToken(token.replace(leadId, `${leadId}x`))).toBeNull();
  });

  it("give every lead its own token, even two leads with the same address", async () => {
    const business = await seedBusiness();
    const [first, second] = [await seedLead(business.id, "dana@example.com"), await seedLead(business.id, "dana@example.com")];
    const [a, b] = [(await unsubscribeLinks(first.id)).url, (await unsubscribeLinks(second.id)).url];
    expect(a).not.toBe(b);
    expect(await verifyUnsubscribeToken(b.split("/u/")[1])).toBe(second.id);
  });

  it.each(["", ".", leadId, `${leadId}.`, ".signature", "not a token"])("reject the malformed token %j", async (token) => {
    expect(await verifyUnsubscribeToken(token)).toBeNull();
  });
});

describe("suppress", () => {
  it("blocks the address for that business and ends the follow-ups of its leads", async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, "Dana@Example.com");
    await suppress(business.id, " dana@example.COM ", "unsubscribed");

    expect(await suppressionRows()).toMatchObject([{ businessId: business.id, email: "dana@example.com", reason: "unsubscribed" }]);
    const after = await reload(lead);
    expect(after).toMatchObject({ emailOptOut: true, followUpStopReason: "unsubscribed" });
    expect(after.followUpStoppedAt).toBeInstanceOf(Date);
  });

  it("leaves other customers and other businesses alone", async () => {
    const [business, other] = [await seedBusiness(), await seedBusiness()];
    const sameBusinessOtherPerson = await seedLead(business.id, "sam@example.com");
    const samePersonOtherBusiness = await seedLead(other.id, "dana@example.com");
    await seedLead(business.id, "dana@example.com");
    await suppress(business.id, "dana@example.com", "unsubscribed");

    for (const lead of [sameBusinessOtherPerson, samePersonOtherBusiness]) {
      expect(await reload(lead)).toMatchObject({ emailOptOut: false, followUpStoppedAt: null });
    }
    expect(await suppressionFor(other.id, "dana@example.com")).toBeNull();
  });

  it("can be repeated without piling up rows", async () => {
    const business = await seedBusiness();
    await suppress(business.id, "dana@example.com", "unsubscribed");
    await suppress(business.id, "dana@example.com", "unsubscribed");
    await suppress(null, "dana@example.com", "bounce");
    await suppress(null, "dana@example.com", "bounce");
    expect(await suppressionRows()).toHaveLength(2);
  });

  it('records "not now" as a pause: follow-ups stop but the lead is not opted out', async () => {
    const business = await seedBusiness();
    const lead = await seedLead(business.id, "dana@example.com");
    await suppress(business.id, "dana@example.com", "not_now");
    const after = await reload(lead);
    expect(after).toMatchObject({ emailOptOut: false, followUpStopReason: "not_now" });
    expect(after.followUpStoppedAt).toBeInstanceOf(Date);
    expect(await suppressionFor(business.id, "dana@example.com")).toBe("not_now");
  });

  it("only ever strengthens the recorded reason", async () => {
    const business = await seedBusiness();
    await suppress(business.id, "dana@example.com", "not_now");
    await suppress(business.id, "dana@example.com", "unsubscribed");
    expect(await suppressionFor(business.id, "dana@example.com")).toBe("unsubscribed");
    await suppress(business.id, "dana@example.com", "not_now");
    expect(await suppressionFor(business.id, "dana@example.com")).toBe("unsubscribed");
  });

  it("keeps the original reason a sequence ended", async () => {
    const business = await seedBusiness();
    const stoppedAt = new Date("2027-01-05T16:00:00Z");
    const lead = await seedLead(business.id, "dana@example.com", { followUpStoppedAt: stoppedAt, followUpStopReason: "booked" });
    await suppress(business.id, "dana@example.com", "unsubscribed");
    expect(await reload(lead)).toMatchObject({ emailOptOut: true, followUpStoppedAt: stoppedAt, followUpStopReason: "booked" });
  });

  it("blocks platform-wide when no business is given", async () => {
    const [one, other] = [await seedBusiness(), await seedBusiness()];
    const leads = [await seedLead(one.id, "dana@example.com"), await seedLead(other.id, "dana@example.com")];
    await suppress(null, "dana@example.com", "bounce");
    for (const lead of leads) expect(await reload(lead)).toMatchObject({ emailOptOut: true, followUpStopReason: "bounce" });
    expect(await suppressionFor(one.id, "dana@example.com")).toBe("bounce");
    expect(await suppressionFor(null, "dana@example.com")).toBe("bounce");
  });

  it("reports the strongest of a business block and a platform block", async () => {
    const business = await seedBusiness();
    await suppress(business.id, "dana@example.com", "not_now");
    await suppress(null, "dana@example.com", "complaint");
    expect(await suppressionFor(business.id, "dana@example.com")).toBe("complaint");
  });
});

describe("resubscribe", () => {
  it("lifts the customer's own opt-out for that business only", async () => {
    const [business, other] = [await seedBusiness(), await seedBusiness()];
    await suppress(business.id, "dana@example.com", "unsubscribed");
    await suppress(other.id, "dana@example.com", "unsubscribed");
    await resubscribe(business.id, "Dana@example.com");
    expect(await suppressionFor(business.id, "dana@example.com")).toBeNull();
    expect(await suppressionFor(other.id, "dana@example.com")).toBe("unsubscribed");
  });

  it("does not lift a bounce or a spam complaint", async () => {
    const business = await seedBusiness();
    await suppress(business.id, "dana@example.com", "complaint");
    await suppress(null, "dana@example.com", "bounce");
    await resubscribe(business.id, "dana@example.com");
    expect(await suppressionFor(business.id, "dana@example.com")).toBe("complaint");
    expect(await suppressionFor(null, "dana@example.com")).toBe("bounce");
  });
});

describe("emailBusiness", () => {
  it("presents the business with its postal address, licence line and brand colours", async () => {
    const business = await seedBusiness({
      name: "Summit Ridge Roofing",
      phone: " 303-555-0142 ",
      email: "maria@summitridge.example",
      addressLine: "1420 Larimer St",
      city: "Denver",
      region: "CO",
      postalCode: "80202",
      profile: { ...defaultProfile(), ownerName: " Maria ", licenseNumber: "RC-204418" },
      brand: { colors: { primary: "#1F4E79", accent: "not a colour", ink: "#012", paper: "#ffffff" }, fontPair: "bold", tone: "", tagline: "" },
    });
    expect(emailBusiness(business, "https://app.example.com/m/ast_1/logo.png")).toEqual({
      name: "Summit Ridge Roofing",
      ownerName: "Maria",
      phone: "303-555-0142",
      replyTo: "maria@summitridge.example",
      postalAddress: "1420 Larimer St, Denver, CO 80202",
      licenseNumber: "Lic. #RC-204418",
      logoUrl: "https://app.example.com/m/ast_1/logo.png",
      colors: { primary: "#1f4e79", accent: "#f97316", ink: "#001122" },
    });
  });

  it("writes an address typed with stray spaces as one clean line", async () => {
    const business = await seedBusiness({ addressLine: " 1420 Larimer St  ", city: " Denver", region: "CO ", postalCode: " 80202 " });
    expect(emailBusiness(business, null).postalAddress).toBe("1420 Larimer St, Denver, CO 80202");
  });

  it("has no reply address, phone or licence line when the business has not entered them", async () => {
    const business = await seedBusiness({ email: "  ", phone: null });
    expect(emailBusiness(business, null)).toMatchObject({ replyTo: null, phone: null, licenseNumber: null, logoUrl: null, postalAddress: "" });
  });
});
