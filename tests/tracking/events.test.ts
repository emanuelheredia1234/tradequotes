import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import type { Business, Link } from "@/server/db/schema";
import type { EventType } from "@/lib/types";
import { sanitizeMeta, sanitizePublicMeta, track } from "@/server/analytics/events";
import { createLink } from "@/server/links/service";
import { resetRateLimits } from "@/server/security/rate-limit";
import { POST } from "@/app/api/public/events/route";
import { deferred } from "./deferred";
import { ORIGIN, createTenant, eventsOf, request } from "./helpers";

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  const { deferred: scope } = await import("./deferred");
  return { ...actual, after: scope.after };
});

const VISITOR = "v_4f9a1c7e2b8d";
let acme: Business;
let rival: Business;
let link: Link;
let rivalLink: Link;

beforeAll(async () => {
  acme = await createTenant("Acme Roofing");
  rival = await createTenant("Rival Plumbing", { tradeId: "plumbing" });
  link = await createLink({ businessId: acme.id, platform: "instagram", label: "bio" });
  rivalLink = await createLink({ businessId: rival.id, platform: "instagram", label: "bio" });
});

beforeEach(async () => {
  resetRateLimits();
  const db = await getDb();
  await db.delete(schema.events);
});

afterAll(async () => {
  await closeDb();
});

/** Posts the way `navigator.sendBeacon(url, JSON.stringify(event))` does: a string body arrives as text/plain. */
async function beacon(body: string, opts: { contentType?: string | null; ip?: string; headers?: Record<string, string> } = {}): Promise<Response> {
  const headers: Record<string, string> = { "x-forwarded-for": opts.ip ?? "198.51.100.40", ...opts.headers };
  if (opts.contentType !== null) headers["content-type"] = opts.contentType ?? "text/plain;charset=UTF-8";
  const res = await POST(request("/api/public/events", { method: "POST", headers, body }), { params: Promise.resolve({}) });
  await deferred.flush();
  return res;
}

/** A POST whose body is a stream with no declared length, as a chunked upload arrives. */
function streamed(body: ReadableStream<Uint8Array>, headers: Record<string, string>): NextRequest {
  // Node requires `duplex` for a stream body; Next's RequestInit type does not list it.
  const init = { method: "POST", headers, body, duplex: "half" } as ConstructorParameters<typeof NextRequest>[1];
  return new NextRequest(ORIGIN + "/api/public/events", init);
}

const event = (over: Record<string, unknown> = {}) => JSON.stringify({ slug: acme.slug, type: "form_view", visitorId: VISITOR, ...over });

describe("track", () => {
  it("stores an event with its lead, visitor, link and details", async () => {
    await track({ businessId: acme.id, type: "lead_created", leadId: "led_1", visitorId: VISITOR, linkCode: link.code, meta: { service: "roof_repair", photos: 2, hasPhone: true } });

    const [stored] = await eventsOf(acme.id);
    expect(stored).toMatchObject({
      businessId: acme.id,
      type: "lead_created",
      leadId: "led_1",
      visitorId: VISITOR,
      linkCode: link.code,
      meta: { service: "roof_repair", photos: 2, hasPhone: true },
    });
    expect(stored.createdAt).toBeInstanceOf(Date);
  });

  it("stores a bare event with empty details", async () => {
    await track({ businessId: acme.id, type: "job_won" });
    expect(await eventsOf(acme.id)).toMatchObject([{ type: "job_won", leadId: null, visitorId: null, linkCode: null, meta: {} }]);
  });

  it("keeps the event but drops a visitor id or link code that is not one", async () => {
    await track({ businessId: acme.id, type: "form_view", visitorId: "jane.doe@example.com", linkCode: "not a code!" });
    await track({ businessId: acme.id, type: "form_view", visitorId: "short", linkCode: "x".repeat(40) });
    expect(await eventsOf(acme.id)).toMatchObject([
      { visitorId: null, linkCode: null },
      { visitorId: null, linkCode: null },
    ]);
  });

  it("never throws, even when the write fails", async () => {
    const broken = { businessId: null as unknown as string, type: "form_view" as EventType };
    await expect(track(broken)).resolves.toBeUndefined();
    await expect(track({ businessId: acme.id, type: "form_view", meta: "nonsense" as unknown as Record<string, unknown> })).resolves.toBeUndefined();
    // The failed write stored nothing; the odd-but-valid one stored an event with empty details.
    expect(await eventsOf(acme.id)).toMatchObject([{ type: "form_view", meta: {} }]);
  });

  it("writes inside the caller's transaction and disappears with it on rollback", async () => {
    const db = await getDb();
    await db.transaction(async (tx) => {
      await track({ businessId: acme.id, type: "booking_created", leadId: "led_kept" }, tx);
    });
    await expect(
      db.transaction(async (tx) => {
        await track({ businessId: acme.id, type: "booking_created", leadId: "led_rolled_back" }, tx);
        throw new Error("the booking failed");
      }),
    ).rejects.toThrow("the booking failed");

    expect((await eventsOf(acme.id)).map((e) => e.leadId)).toEqual(["led_kept"]);
  });

  it("does not poison the caller's transaction when the event cannot be written", async () => {
    const db = await getDb();
    await db.transaction(async (tx) => {
      await track({ businessId: null as unknown as string, type: "booking_created" }, tx);
      // The business logic that follows must still be able to write and commit.
      await tx.insert(schema.events).values({ businessId: acme.id, type: "booking_created", leadId: "led_after_failure" });
    });
    expect((await eventsOf(acme.id)).map((e) => e.leadId)).toEqual(["led_after_failure"]);
  });
});

describe("sanitizeMeta", () => {
  it("strips keys named like contact details, however they are spelled", () => {
    const clean = sanitizeMeta({
      email: "jane@example.com",
      Email_Address: "jane@example.com",
      customerEmail: "jane@example.com",
      phone: "512-555-0142",
      phoneNumber: 5125550142,
      mobile: "5125550142",
      name: "Jane Doe",
      first_name: "Jane",
      lastName: "Doe",
      address: "12 Oak St",
      streetAddress: "12 Oak St",
      step: 2,
      service: "roof_repair",
    });
    expect(clean).toEqual({ step: 2, service: "roof_repair" });
  });

  it("keeps yes/no flags about contact details: they say nothing about the person", () => {
    expect(sanitizeMeta({ hasPhone: true, hasEmail: false, nameGiven: true })).toEqual({ hasPhone: true, hasEmail: false, nameGiven: true });
  });

  it("drops values that are an email address or a phone number under any key", () => {
    const clean = sanitizeMeta({
      note: "reach me at jane.doe@example.com please",
      contact: "(512) 555-0142",
      intl: "+44 20 7946 0958",
      field: "postalCode",
      day: "2027-01-20",
      count: 3,
    });
    expect(clean).toEqual({ field: "postalCode", day: "2027-01-20", count: 3 });
  });

  it("cleans nested objects and lists the same way, to a limited depth", () => {
    const clean = sanitizeMeta({
      upload: { ok: true, bytes: 120_000, fileName: "IMG_0042.jpg", owner: { email: "jane@example.com", device: "iphone" } },
      steps: [1, 2, "jane@example.com", { email: "jane@example.com", n: 3 }, [4, [5]]],
      deep: { a: { b: { c: 1 } } },
    });
    expect(clean).toEqual({
      upload: { ok: true, bytes: 120_000, owner: { device: "iphone" } },
      steps: [1, 2, { n: 3 }, [4]],
      deep: { a: {} },
    });
  });

  it("removes control characters and shortens long text", () => {
    const clean = sanitizeMeta({ field: "postal\u0000Code\u001b[31m\n", long: "x".repeat(5000) });
    expect(clean.field).toBe("postal Code [31m");
    expect(clean.long).toBe("x".repeat(200));
  });

  it("drops values that cannot be stored as JSON", () => {
    const clean = sanitizeMeta({ a: undefined, b: () => 1, c: Symbol("s"), d: Number.NaN, e: Infinity, f: BigInt(10), g: null, h: 0, i: "" });
    expect(clean).toEqual({ g: null, h: 0, i: "" });
  });

  it("limits the number of entries and the total size, keeping the first entries", () => {
    const many = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(sanitizeMeta(many))).toEqual(Array.from({ length: 24 }, (_, i) => `k${i}`));

    const big = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`k${i}`, "y".repeat(200)]));
    const clean = sanitizeMeta(big);
    expect(Buffer.byteLength(JSON.stringify(clean))).toBeLessThanOrEqual(2048);
    expect(Object.keys(clean)).toEqual(Array.from({ length: Object.keys(clean).length }, (_, i) => `k${i}`));
    expect(Object.keys(clean).length).toBeGreaterThan(5);
  });

  it("turns anything that is not a plain object into empty details", () => {
    for (const value of [null, undefined, "text", 42, ["a"]]) {
      expect(sanitizeMeta(value as unknown as Record<string, unknown>)).toEqual({});
    }
  });
});

describe("sanitizeMeta, hostile keys and values", () => {
  it("drops keys that are not plain identifiers, including __proto__ and markup", () => {
    const input = JSON.parse('{"__proto__": {"polluted": true}, "<img src=x onerror=alert(1)>": 1, "a b": 2, "ok_key": 3, "": 4, "constructor": 5}') as Record<string, unknown>;
    const clean = sanitizeMeta(input);
    expect(clean).toEqual({ ok_key: 3, constructor: 5 });
    expect(Object.getPrototypeOf(clean)).toBe(Object.prototype);
  });

  it("drops text with a phone number inside it", () => {
    expect(sanitizeMeta({ note: "call me on 512-555-0142 after 5", digits: "my number 5125550142", step: "step-2", day: "2027-01-20" })).toEqual({ step: "step-2", day: "2027-01-20" });
  });

  it("removes direction overrides that could disguise a value", () => {
    expect(sanitizeMeta({ field: "abc\u202Edcba\u2066x" }).field).toBe("abc dcba x");
  });
});

describe("sanitizePublicMeta", () => {
  it("keeps short tokens, numbers, flags and nulls", () => {
    expect(sanitizePublicMeta({ step: 2, field: "postal_code", ok: true, reason: null, tier: "better", ms: 1234.5 })).toEqual({ step: 2, field: "postal_code", ok: true, reason: null, tier: "better", ms: 1234.5 });
  });

  it("drops free text, markup, long strings, lists and objects", () => {
    expect(
      sanitizePublicMeta({
        who: "Jane Doe",
        html: "<script>alert(1)</script>",
        long: "x".repeat(65),
        list: ["a"],
        nested: { a: 1 },
        nan: Number.NaN,
        keep: "ok",
      }),
    ).toEqual({ keep: "ok" });
  });

  it("keeps at most 12 entries and nothing that is not an object", () => {
    expect(Object.keys(sanitizePublicMeta(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, i]))))).toHaveLength(12);
    for (const value of [null, "x", 3, [1]]) expect(sanitizePublicMeta(value)).toEqual({});
  });
});

describe("POST /api/public/events", () => {
  it("stores a sendBeacon event sent as text/plain and answers 204 with no body", async () => {
    const res = await beacon(event({ type: "form_start", src: link.code, meta: { step: 1 } }));

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await eventsOf(acme.id)).toMatchObject([{ type: "form_start", visitorId: VISITOR, linkCode: link.code, leadId: null, meta: { step: 1 } }]);
  });

  it.each([["application/json"], ["text/plain"], [null]])("accepts content type %s", async (contentType) => {
    const res = await beacon(event(), { contentType });
    expect(res.status).toBe(204);
    expect(await eventsOf(acme.id)).toHaveLength(1);
  });

  it.each(["form_view", "form_start", "form_step", "photo_upload", "booking_started"] as const)("accepts %s", async (type) => {
    await beacon(event({ type }));
    expect((await eventsOf(acme.id)).map((e) => e.type)).toEqual([type]);
  });

  it("answers before the event is written", async () => {
    const res = await POST(request("/api/public/events", { method: "POST", headers: { "content-type": "text/plain", "x-forwarded-for": "198.51.100.41" }, body: event() }), {
      params: Promise.resolve({}),
    });
    expect(res.status).toBe(204);
    expect(deferred.scheduled).toBe(1);
    await deferred.flush();
    expect(await eventsOf(acme.id)).toHaveLength(1);
  });

  it("records the event without a link when the code is unknown or belongs to another business", async () => {
    await beacon(event({ src: rivalLink.code }));
    await beacon(event({ src: "zzzzzzz" }));
    await beacon(event({ src: "<script>" }));

    expect((await eventsOf(acme.id)).map((e) => e.linkCode)).toEqual([null, null, null]);
    expect(await eventsOf(rival.id)).toEqual([]);
  });

  it.each([
    ["an empty body", ""],
    ["text that is not JSON", "slug=acme&type=form_view"],
    ["broken JSON", '{"slug": "acme-roofing", "type": '],
    ["a JSON array", "[]"],
    ["a JSON string", '"form_view"'],
    ["null", "null"],
  ])("answers 204 and stores nothing for %s", async (_name, body) => {
    const res = await beacon(body);
    expect(res.status).toBe(204);
    expect(deferred.scheduled).toBe(0);
    const db = await getDb();
    expect(await db.select().from(schema.events)).toEqual([]);
  });

  it.each([
    ["a missing slug", { slug: undefined }],
    ["a slug of the wrong type", { slug: 42 }],
    ["a missing type", { type: undefined }],
    ["a type only the server may record", { type: "lead_created" }],
    ["another server-only type", { type: "link_click" }],
    ["an unknown type", { type: "page_view" }],
    ["a missing visitor id", { visitorId: undefined }],
    ["a visitor id that is too short", { visitorId: "abc1234" }],
    ["a visitor id that is too long", { visitorId: "v".repeat(65) }],
    ["an email address as visitor id", { visitorId: "jane.doe@example.com" }],
    ["a visitor id with markup", { visitorId: "<script>alert(1)</script>" }],
    ["a link code that is far too long", { src: "x".repeat(33) }],
    ["details that are not an object", { meta: "step 1" }],
    ["details that are a list", { meta: [1, 2] }],
  ])("answers 204 and stores nothing for %s", async (_name, over) => {
    const res = await beacon(event(over));
    expect(res.status).toBe(204);
    const db = await getDb();
    expect(await db.select().from(schema.events)).toEqual([]);
  });

  it("answers 204 and stores nothing for a business that does not exist", async () => {
    for (const slug of ["no-such-business", "../etc/passwd", "ACME ROOFING", "a".repeat(64)]) {
      const res = await beacon(event({ slug }));
      expect(res.status).toBe(204);
    }
    const db = await getDb();
    expect(await db.select().from(schema.events)).toEqual([]);
  });

  it("ignores an oversized body", async () => {
    const res = await beacon(event({ meta: { filler: "z".repeat(5000) } }));
    expect(res.status).toBe(204);
    expect(await eventsOf(acme.id)).toEqual([]);

    const declared = await beacon(event(), { headers: { "content-length": "999999" } });
    expect(declared.status).toBe(204);
    expect(await eventsOf(acme.id)).toEqual([]);
  });

  it("strips personal data from the details before storing", async () => {
    await beacon(
      event({
        type: "form_step",
        meta: { step: 3, email: "jane.doe@example.com", phone: "512-555-0142", customerName: "Jane Doe", address: "12 Oak St", lastField: "jane.doe@example.com", hasPhone: true },
      }),
    );

    const [stored] = await eventsOf(acme.id);
    expect(stored.meta).toEqual({ step: 3, hasPhone: true });
    expect(JSON.stringify(stored)).not.toMatch(/jane|512|oak st/i);
  });

  it("ignores fields it does not know, such as a lead id supplied by the browser", async () => {
    await beacon(event({ leadId: "led_someone_elses", businessId: rival.id }));
    expect(await eventsOf(acme.id)).toMatchObject([{ businessId: acme.id, leadId: null }]);
    expect(await eventsOf(rival.id)).toEqual([]);
  });

  it("allows 120 events a minute from one address, then answers 429 and stores no more", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 123; i++) statuses.push((await beacon(event({ type: "form_step", meta: { n: i } }), { ip: "203.0.113.50" })).status);

    expect(statuses.slice(0, 120).every((s) => s === 204)).toBe(true);
    expect(statuses.slice(120)).toEqual([429, 429, 429]);
    expect(await eventsOf(acme.id)).toHaveLength(120);

    // Another visitor is not held back by the first one's limit.
    expect((await beacon(event(), { ip: "203.0.113.51" })).status).toBe(204);
    const db = await getDb();
    expect(await db.select().from(schema.events).where(eq(schema.events.businessId, acme.id))).toHaveLength(121);
  });

  it("stores only flat, short, plain values from the browser", async () => {
    await beacon(event({ type: "form_step", meta: { step: 2, field: "zip", note: "<img src=x onerror=alert(1)>", deep: { a: { b: 1 } }, list: [1, 2], "<b>": 1, text: "I need a new roof asap" } }));
    const [stored] = await eventsOf(acme.id);
    expect(stored.meta).toEqual({ step: 2, field: "zip" });
  });

  it("ignores events another site makes a visitor's browser send", async () => {
    await beacon(event(), { headers: { origin: "https://evil.example" } });
    await beacon(event(), { headers: { origin: "null" } });
    await beacon(event(), { headers: { "sec-fetch-site": "cross-site" } });
    expect(await eventsOf(acme.id)).toEqual([]);

    // The quote page itself, also when it is framed on the contractor's own site.
    await beacon(event(), { headers: { origin: ORIGIN, "sec-fetch-site": "same-origin" } });
    await beacon(event(), { headers: { "sec-fetch-site": "same-origin" } });
    expect(await eventsOf(acme.id)).toHaveLength(2);
  });

  it("stops reading a body sent without a length as soon as it is too large", async () => {
    let pulled = 0;
    const chunk = new TextEncoder().encode(event({ meta: { step: 1 } }).padEnd(1024, " "));
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 1000) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const req = streamed(endless, { "content-type": "text/plain", "x-forwarded-for": "198.51.100.42" });
    const res = await POST(req, { params: Promise.resolve({}) });
    await deferred.flush();

    expect(res.status).toBe(204);
    expect(pulled).toBeLessThan(10);
    expect(await eventsOf(acme.id)).toEqual([]);
  });

  it("accepts a small body sent without a length", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(event({ type: "photo_upload" })));
        controller.close();
      },
    });
    const req = streamed(body, { "x-forwarded-for": "198.51.100.43" });
    expect((await POST(req, { params: Promise.resolve({}) })).status).toBe(204);
    await deferred.flush();
    expect((await eventsOf(acme.id)).map((e) => e.type)).toEqual(["photo_upload"]);
  });

  it("caps the events one business receives a minute, however many addresses send them", async () => {
    for (let i = 0; i < 610; i++) await beacon(event({ type: "form_step" }), { ip: `10.${Math.floor(i / 250)}.${i % 250}.1` });
    expect(await eventsOf(acme.id)).toHaveLength(600);

    // Another contractor's quote page keeps working.
    await beacon(JSON.stringify({ slug: rival.slug, type: "form_view", visitorId: VISITOR }), { ip: "10.9.9.9" });
    expect(await eventsOf(rival.id)).toHaveLength(1);
  });
});
