import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { resetRateLimits } from "@/server/security/rate-limit";
import { priceService, totalEstimate, validateAnswers, type PricedService } from "@/server/estimate/engine";
import { pricedService } from "@/server/trades";
import { openSlots } from "@/server/booking/service";
import { getBusiness } from "@/server/businesses/service";
import { previewSlots, updateOperations } from "@/server/settings/operations";
import { GET as listRoute, POST as createRoute } from "@/app/api/app/services/route";
import { PATCH as patchRoute } from "@/app/api/app/services/[id]/route";
import { POST as previewRoute } from "@/app/api/app/services/preview/route";
import { PATCH as operationsRoute } from "@/app/api/app/settings/operations/route";
import { POST as previewSlotsRoute } from "@/app/api/app/settings/operations/preview-slots/route";
import { toDraft, toFields } from "@/components/price-book/draft";
import { dollarsInput, parseDollars, type PriceBookService, type PricePreview, type ServiceFields } from "@/lib/dto/price-book";
import type { SlotPreview } from "@/lib/dto/operations";
import { defaultSettings } from "@/lib/defaults";
import type { BookingSettings, FollowUpSettings, ServiceQuestion } from "@/lib/types";
import { addLead, call, createTenant, type Tenant } from "./helpers";

/**
 * Regression tests for the defects found in the review of the price book and
 * the estimate, follow-up and booking settings.
 */

let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  acme = await createTenant("Review Co");
  rival = await createTenant("Review Rival Co");
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await closeDb();
});

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomAnswers(questions: ServiceQuestion[], next: () => number): Record<string, string | number | boolean> {
  const answers: Record<string, string | number | boolean> = {};
  for (const q of questions) {
    if (next() < 0.15) continue;
    if (q.type === "select") answers[q.key] = q.options[Math.floor(next() * q.options.length)].value;
    else if (q.type === "boolean") answers[q.key] = next() < 0.5;
    else if (q.type === "number") {
      const min = q.min ?? 1;
      const max = q.max ?? 5000;
      const n = Math.round((min + next() * (max - min)) * 10) / 10;
      // The quote form posts what the customer typed; some answers arrive as text with separators.
      answers[q.key] = next() < 0.3 ? n.toLocaleString("en-US") : n;
    } else answers[q.key] = "Some words";
  }
  return answers;
}

const service = (o: Partial<ServiceFields> = {}): ServiceFields => ({
  name: "Test work",
  description: "",
  unit: "sqft",
  unitLabel: "per sq ft",
  priceLowCents: 1_000,
  priceHighCents: 2_000,
  minChargeCents: 0,
  defaultQty: 100,
  durationHint: "",
  urgent: false,
  bookingMode: "visit",
  questions: [],
  ...o,
});

function create(t: Tenant, fields: unknown) {
  return call<{ service: PriceBookService }>(createRoute, { method: "POST", path: "/api/app/services", cookie: t.cookie, body: { source: "blank", service: fields } });
}

function patch(t: Tenant, id: string, body: unknown) {
  return call<{ service: PriceBookService }>(patchRoute, { method: "PATCH", path: `/api/app/services/${id}`, cookie: t.cookie, body, params: { id } });
}

function preview(t: Tenant, fields: unknown, answers: Record<string, string | number | boolean>) {
  return call<{ preview: PricePreview }>(previewRoute, { method: "POST", path: "/api/app/services/preview", cookie: t.cookie, body: { service: fields, answers } });
}

function priced(s: ServiceFields): PricedService {
  return { key: "x", name: s.name, unit: s.unit, unitLabel: s.unitLabel, priceLowCents: s.priceLowCents, priceHighCents: s.priceHighCents, minChargeCents: s.minChargeCents, defaultQty: s.defaultQty, questions: s.questions };
}

/** Questions as stored, with the optional flags the editor writes only when set. */
function canonical(questions: ServiceQuestion[]): unknown {
  return JSON.parse(JSON.stringify(questions, (key, value: unknown) => (key === "required" && value === false ? undefined : key === "help" && value === "" ? undefined : value)));
}

// ───────────────────────────── Round trip ─────────────────────────────

describe("saving a service through the editor unchanged", () => {
  it.each(["kitchen-bath-remodeling", "hvac", "handyman"])("stores every %s service exactly as before, so it prices identically", async (trade) => {
    const owner = await createTenant(`Round trip ${trade}`, trade);
    const before = (await call<{ services: PriceBookService[] }>(listRoute, { method: "GET", path: "/api/app/services", cookie: owner.cookie })).data.services;
    expect(before.length).toBeGreaterThan(2);
    const next = rng(trade.length * 7919);
    for (const s of before) {
      const res = await patch(owner, s.id, { ...toFields(toDraft(s)), active: s.active, ifVersion: s.version });
      expect(res.status, `${s.key}: ${JSON.stringify(res.error)}`).toBe(200);
      const after = res.data.service;
      const { questions: qb, version: vb, ...restBefore } = s;
      const { questions: qa, version: va, ...restAfter } = after;
      expect(restAfter).toEqual(restBefore);
      expect(va).not.toBe(vb);
      // Nothing lost or reordered: keys, option values and every effect survive.
      expect(canonical(qa)).toEqual(canonical(qb));
      for (let i = 0; i < 25; i++) {
        const raw = randomAnswers(s.questions, next);
        const { answers } = validateAnswers(priced(s), raw);
        expect(priceService(priced(after), answers)).toEqual(priceService(priced(s), answers));
      }
    }
  });

  it.each([
    [1999, "19.99"],
    [10, "0.10"],
    [1_234_567, "12345.67"],
    [123_456_700, "1234567"],
    [1, "0.01"],
    [100_000_000, "1000000"],
  ])("keeps %i cents exact through the dollar text the editor shows", (cents, text) => {
    expect(dollarsInput(cents)).toBe(text);
    expect(parseDollars(dollarsInput(cents))).toBe(cents);
    const fields = service({ priceLowCents: cents, priceHighCents: cents, minChargeCents: cents });
    const back = toFields(toDraft(fields));
    expect([back.priceLowCents, back.priceHighCents, back.minChargeCents]).toEqual([cents, cents, cents]);
  });

  it("reads typed dollars like 0.1 and $1,234,567 as exact cents", () => {
    expect(parseDollars("0.1")).toBe(10);
    expect(parseDollars("19.99")).toBe(1999);
    expect(parseDollars("$1,234,567")).toBe(123_456_700);
    expect(parseDollars("1.005")).toBeNull();
  });

  it("keeps optional fields: hints, units, bounds, required flags and combined effects", async () => {
    const fields = service({
      questions: [
        { type: "number", key: "area", label: "Area", help: "Roughly is fine", unit: "sq ft", min: 10, max: 900, role: "quantity", required: true },
        { type: "select", key: "grade", label: "Grade", options: [
          { value: "basic", label: "Basic" },
          { value: "mid", label: "Mid", multiply: 1.125, addLow: 50, addHigh: 75 },
          { value: "top", label: "Top", multiply: 0.875 },
        ] },
        { type: "boolean", key: "haul", label: "Haul away?", whenTrue: { addLow: 100, addHigh: 250 } },
        { type: "text", key: "notes", label: "Anything else?" },
      ],
    });
    const res = await create(acme, toFields(toDraft(fields)));
    expect(res.status).toBe(200);
    expect(res.data.service.questions).toEqual(fields.questions);
  });
});

// ───────────────────────────── Try it ─────────────────────────────

describe("Try it equals the engine", () => {
  it("for random answers, including answers typed as text", async () => {
    const fields = service({
      minChargeCents: 30_000,
      questions: [
        { type: "number", key: "area", label: "Area", min: 1, max: 5000, role: "quantity" },
        { type: "select", key: "grade", label: "Grade", required: true, options: [
          { value: "a", label: "A" },
          { value: "b", label: "B", multiply: 1.4 },
          { value: "c", label: "C", multiply: 2, addLow: 100, addHigh: 400 },
        ] },
        { type: "boolean", key: "stairs", label: "Stairs?", whenTrue: { multiply: 1.15 } },
      ],
    });
    const next = rng(42);
    for (let i = 0; i < 60; i++) {
      const raw = randomAnswers(fields.questions, next);
      const res = await preview(acme, fields, raw);
      expect(res.status).toBe(200);
      const { answers } = validateAnswers(priced(fields), raw);
      const price = priceService(priced(fields), answers);
      const total = totalEstimate([{ service: priced(fields), answers }]);
      expect([res.data.preview.exactLowCents, res.data.preview.exactHighCents]).toEqual([price.lowCents, price.highCents]);
      expect([res.data.preview.lowCents, res.data.preview.highCents]).toEqual([total.totalLowCents, total.totalHighCents]);
    }
  });

  it("prices a decimal size typed as text, as the quote form would", async () => {
    const fields = service({ questions: [{ type: "number", key: "area", label: "Area", role: "quantity" }] });
    const res = await preview(acme, fields, { area: "2.5" });
    expect(res.data.preview.quantity).toBe(2.5);
    expect(res.data.preview.exactLowCents).toBe(2_500);
  });
});

// ───────────────────────────── Edge cases ─────────────────────────────

describe("price book edge cases", () => {
  it("prices a service with no questions at its typical size", async () => {
    const res = await preview(acme, service(), {});
    expect(res.data.preview).toMatchObject({ exactLowCents: 100_000, exactHighCents: 200_000, quantitySource: "default" });
  });

  it.each([
    ["a choice that sets the size to 0", { qty: 0 }, "qty"],
    ["a price multiplied by 0", { multiply: 0 }, "multiply"],
    ["a price multiplied by 1000", { multiply: 1000 }, "multiply"],
    ["a negative added amount", { addLow: -50, addHigh: -10 }, "addLow"],
    ["an added amount with only one end", { addLow: 50 }, "addHigh"],
  ])("refuses %s, at the field that is wrong", async (_, effect, field) => {
    const fields = service({ questions: [{ type: "select", key: "pick", label: "Pick", options: [{ value: "a", label: "A" }, { value: "b", label: "B", ...effect }] }] });
    const res = await create(acme, fields);
    expect(res.status).toBe(400);
    expect(res.error?.fields?.[`service.questions.0.options.1.${field}`]).toBeTruthy();
  });

  it("collapses the range to the minimum charge when that is above the high price", async () => {
    const res = await preview(acme, service({ unit: "job", unitLabel: "per job", defaultQty: 1, priceLowCents: 10_000, priceHighCents: 20_000, minChargeCents: 50_000 }), {});
    expect(res.data.preview).toMatchObject({ exactLowCents: 50_000, exactHighCents: 50_000, atMinimum: true, lowCents: 50_000, highCents: 50_000 });
  });

  it("accepts a low price equal to the high price", async () => {
    const res = await create(acme, service({ name: "Flat fee", priceLowCents: 15_000, priceHighCents: 15_000 }));
    expect(res.status).toBe(200);
  });

  it("refuses a number question whose smallest answer is above its largest", async () => {
    const res = await create(acme, service({ questions: [{ type: "number", key: "n", label: "How many?", min: 50, max: 10 }] }));
    expect(res.error?.fields?.["service.questions.0.max"]).toBeTruthy();
  });

  it("refuses two questions that both set the size", async () => {
    const res = await create(acme, service({
      questions: [
        { type: "number", key: "a", label: "Area", role: "quantity" },
        { type: "select", key: "b", label: "Size", options: [{ value: "s", label: "Small", qty: 50 }, { value: "l", label: "Large", qty: 300 }] },
      ],
    }));
    expect(res.error?.fields?.["service.questions.1"]).toBeTruthy();
  });

  it("refuses two choices with the same name, whatever their case or spacing", async () => {
    const res = await create(acme, service({ questions: [{ type: "select", label: "Size", options: [{ label: "Large" }, { label: " large " }] }] as unknown as ServiceQuestion[] }));
    expect(res.status).toBe(400);
    expect(res.error?.fields?.["service.questions.0.options.1.label"]).toBe("Another choice has the same name.");
  });

  it("refuses two questions that ask the same thing", async () => {
    const res = await create(acme, service({ questions: [{ type: "text", label: "Notes" }, { type: "text", label: "notes" }] as unknown as ServiceQuestion[] }));
    expect(res.error?.fields?.["service.questions.1.label"]).toBeTruthy();
  });

  it("stores a typical size of one for a job or visit, as the editor shows it", async () => {
    const res = await create(acme, service({ name: "Whole job", unit: "job", unitLabel: "per job", defaultQty: 7 }));
    expect(res.data.service.defaultQty).toBe(1);
  });

  it("keeps a question's key when it is renamed, so answers on earlier requests still price", async () => {
    const fields = service({ name: "Keyed", questions: [{ type: "select", key: "finish", label: "Finish", options: [{ value: "plain", label: "Plain" }, { value: "fancy", label: "Fancy", multiply: 2 }] }] });
    const created = (await create(acme, fields)).data.service;
    const draft = toDraft(created);
    draft.questions[0].label = "Which finish would you like?";
    draft.questions[0].options[1].label = "Premium";
    const res = await patch(acme, created.id, { ...toFields(draft), ifVersion: created.version });
    const q = res.data.service.questions[0];
    expect(q.key).toBe("finish");
    expect(q.type === "select" && q.options.map((o) => o.value)).toEqual(["plain", "fancy"]);
    const stored = validateAnswers(priced(res.data.service), { finish: "fancy" });
    expect(priceService(priced(res.data.service), stored.answers).lowCents).toBe(200_000);
  });

  it.each([
    ["name", { name: "Deck\nBcc: someone@example.com" }, "service.name"],
    ["choice", { questions: [{ type: "select", label: "Pick", options: [{ label: "A\u0000" }, { label: "B" }] }] }, "service.questions.0.options.0.label"],
    ["unit label", { unitLabel: "per\rsq ft" }, "service.unitLabel"],
  ])("refuses control characters in a %s", async (_, o, path) => {
    const res = await create(acme, service(o as Partial<ServiceFields>));
    expect(res.error?.fields?.[path]).toBe("Use a single line of plain text.");
  });

  it("stores markup in a name as plain text, for the pages and emails to escape", async () => {
    const res = await create(acme, service({ name: `<img src=x onerror="alert(1)">`, questions: [{ type: "select", key: "s", label: "<b>Size</b>", options: [{ value: "a", label: "<script>x</script>" }, { value: "b", label: "B" }] }] }));
    expect(res.status).toBe(200);
    expect(res.data.service.name).toBe(`<img src=x onerror="alert(1)">`);
  });

  it("refuses unknown keys in a service, a question and a choice", async () => {
    expect((await create(acme, { ...service(), price: 1 })).status).toBe(400);
    expect((await create(acme, service({ questions: [{ type: "text", key: "t", label: "T", html: "x" }] as unknown as ServiceQuestion[] }))).status).toBe(400);
    expect((await create(acme, service({ questions: [{ type: "select", key: "s", label: "S", options: [{ value: "a", label: "A", style: "x" }, { value: "b", label: "B" }] }] as unknown as ServiceQuestion[] }))).status).toBe(400);
  });

  it("keeps the request's link and answers when its service is switched off", async () => {
    const created = (await create(acme, service({ name: "Soon off" }))).data.service;
    await addLead(acme.business, created.id, "Soon off");
    const res = await patch(acme, created.id, { active: false });
    expect(res.data.service).toMatchObject({ active: false, requestCount: 1 });
    const db = await getDb();
    const [row] = await db.select().from(schema.services).where(eq(schema.services.id, created.id));
    expect(pricedService(row).priceLowCents).toBe(1_000);
  });
});

// ───────────────────────────── Concurrent saves ─────────────────────────────

describe("concurrent saves of one service", () => {
  it("refuses a save based on an older copy instead of undoing the newer one", async () => {
    const created = (await create(acme, service({ name: "Two tabs" }))).data.service;
    const first = await patch(acme, created.id, { ...toFields(toDraft(created)), priceLowCents: 1_500, ifVersion: created.version });
    expect(first.status).toBe(200);
    const stale = await patch(acme, created.id, { ...toFields(toDraft(created)), name: "Two tabs renamed", ifVersion: created.version });
    expect(stale.status).toBe(409);
    const db = await getDb();
    const [row] = await db.select().from(schema.services).where(eq(schema.services.id, created.id));
    expect(row).toMatchObject({ name: "Two tabs", priceLowCents: 1_500 });
  });

  it("applies quick edits of different fields made at the same moment one after the other", async () => {
    const created = (await create(acme, service({ name: "Racing" }))).data.service;
    const results = await Promise.all([patch(acme, created.id, { priceHighCents: 9_000 }), patch(acme, created.id, { name: "Racing renamed" }), patch(acme, created.id, { active: false })]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const db = await getDb();
    const [row] = await db.select().from(schema.services).where(eq(schema.services.id, created.id));
    expect(row).toMatchObject({ name: "Racing renamed", priceHighCents: 9_000, active: false });
  });

  it("answers 404 for another business's service, even with its current version", async () => {
    const theirs = (await create(rival, service({ name: "Not yours" }))).data.service;
    const res = await patch(acme, theirs.id, { name: "Taken", ifVersion: theirs.version });
    expect(res.status).toBe(404);
    const db = await getDb();
    const [row] = await db.select().from(schema.services).where(eq(schema.services.id, theirs.id));
    expect(row.name).toBe("Not yours");
  });
});

// ───────────────────────────── Booking ─────────────────────────────

const booking = (o: Partial<BookingSettings> = {}): BookingSettings => ({ ...defaultSettings().booking, ...o });
const followUps = (o: Partial<FollowUpSettings> = {}): FollowUpSettings => ({ ...defaultSettings().followUps, ...o });
const closed = { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };

function save(t: Tenant, section: string, data: unknown) {
  return call<{ section: string; data: BookingSettings & FollowUpSettings }>(operationsRoute, { method: "PATCH", path: "/api/app/settings/operations", cookie: t.cookie, body: { section, data } });
}

describe("booking settings", () => {
  it("accepts hours that end at midnight, written 00:00 or 24:00, and offers windows up to midnight", async () => {
    const hours = { ...closed, mon: [{ start: "18:00", end: "00:00" }], tue: [{ start: "20:00", end: "24:00" }] };
    const res = await save(acme, "booking", booking({ hours, windowMinutes: 120, slotStepMinutes: 120, minNoticeHours: 0, maxDaysAhead: 14 }));
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(res.data.data.hours.tue).toEqual([{ start: "20:00", end: "00:00" }]);
    // A Sunday noon in New York: the next Monday and Tuesday are both ahead.
    const now = new Date("2027-03-14T16:00:00Z");
    const slots = await previewSlots({ id: acme.business.id, timezone: "America/New_York" }, res.data.data, now);
    const labels = slots.days.flatMap((d) => d.times.map((t) => t.timeLabel));
    expect(labels.some((l) => /10.*12 am|10 pm.*midnight/i.test(l))).toBe(true);
  });

  it.each([
    ["overlapping ranges", { hours: { ...closed, mon: [{ start: "08:00", end: "12:00" }, { start: "11:00", end: "15:00" }] } }, "data.hours.mon.1.start"],
    ["a range shorter than one arrival window", { windowMinutes: 240, slotStepMinutes: 240, hours: { ...closed, mon: [{ start: "08:00", end: "10:00" }] } }, "data.hours.mon.0.end"],
    ["a range that ends before it starts", { hours: { ...closed, mon: [{ start: "12:00", end: "08:00" }] } }, "data.hours.mon.0.end"],
    ["a step longer than the window", { windowMinutes: 60, slotStepMinutes: 120 }, "data.slotStepMinutes"],
    ["no capacity", { capacityPerWindow: 0 }, "data.capacityPerWindow"],
    ["notice longer than the booking horizon", { minNoticeHours: 168, maxDaysAhead: 3 }, "data.minNoticeHours"],
    ["notice equal to the booking horizon", { minNoticeHours: 72, maxDaysAhead: 3 }, "data.minNoticeHours"],
    ["booking on with every day closed", { enabled: true, hours: closed }, "data.hours"],
    ["an end time of 25:00", { hours: { ...closed, mon: [{ start: "08:00", end: "25:00" }] } }, "data.hours.mon.0.end"],
  ])("refuses %s", async (_, o, path) => {
    const res = await save(acme, "booking", booking(o as Partial<BookingSettings>));
    expect(res.status).toBe(400);
    expect(res.error?.fields?.[path]).toBeTruthy();
  });

  it("allows every day closed while booking is off", async () => {
    expect((await save(acme, "booking", booking({ enabled: false, hours: closed }))).status).toBe(200);
  });

  it("drops time off that ended before today in the business's time zone and keeps the rest", async () => {
    const now = new Date("2027-06-10T02:00:00Z"); // 9 June, 10 pm in New York.
    const data = booking({ timeOff: [{ from: "2027-06-01", to: "2027-06-08" }, { from: "2027-06-05", to: "2027-06-09", label: "Ends today" }, { from: "2027-07-01", to: "2027-07-04" }] });
    const settings = await updateOperations(acme.business.id, { section: "booking", data }, now);
    expect(settings.booking.timeOff.map((t) => t.to)).toEqual(["2027-06-09", "2027-07-04"]);
  });

  it("previews exactly the windows a customer is then offered on the estimate page", async () => {
    const data = booking({ enabled: true, minNoticeHours: 2, maxDaysAhead: 10, windowMinutes: 120, slotStepMinutes: 60, hours: { ...closed, mon: [{ start: "08:00", end: "12:00" }, { start: "13:00", end: "00:00" }], sat: [{ start: "09:00", end: "13:00" }] } });
    const res = await call<{ preview: SlotPreview }>(previewSlotsRoute, { method: "POST", path: "/api/app/settings/operations/preview-slots", cookie: acme.cookie, body: data });
    expect(res.status).toBe(200);
    expect((await save(acme, "booking", data)).status).toBe(200);
    const business = (await getBusiness(acme.business.id))!;
    const offered = await openSlots(business);
    expect(res.data.preview.total).toBe(offered.length);
    expect(res.data.preview.soonest).toBe(offered[0]?.label ?? null);
    expect(res.data.preview.days.flatMap((d) => d.times.map((t) => t.start))).toEqual(
      res.data.preview.days.flatMap((d) => offered.filter((s) => s.day === d.day).slice(0, 6).map((s) => s.start.toISOString())),
    );
  });

  it("previews against the signed-in business's settings shape only, refusing unknown keys", async () => {
    const res = await call(previewSlotsRoute, { method: "POST", path: "/api/app/settings/operations/preview-slots", cookie: rival.cookie, body: { ...booking(), businessId: acme.business.id } });
    expect(res.status).toBe(400);
  });
});

describe("follow-up settings", () => {
  it.each([
    ["steps out of order", { stepsHours: [24, 3] }],
    ["the same step twice", { stepsHours: [24, 24] }],
    ["a step of zero hours", { stepsHours: [0, 24] }],
    ["a step over 30 days", { stepsHours: [721] }],
    ["sending hours that leave no window", { quietStart: 9, quietEnd: 9 }],
    ["sending hours that end before they start", { quietStart: 20, quietEnd: 8 }],
    ["the same reminder twice", { reminderHours: [24, 24] }],
    ["an unknown key", { sms: true }],
  ])("refuses %s", async (_, o) => {
    const res = await save(acme, "followUps", followUps(o as Partial<FollowUpSettings>));
    expect(res.status).toBe(400);
  });

  it("accepts a follow-up 500 hours after the estimate", async () => {
    const res = await save(acme, "followUps", followUps({ stepsHours: [3, 500] }));
    expect(res.status).toBe(200);
    expect(res.data.data.stepsHours).toEqual([3, 500]);
  });

  it("accepts reminders that are longer than the booking notice; the scheduler skips the ones already past", async () => {
    expect((await save(acme, "followUps", followUps({ reminderHours: [168, 48, 24] }))).status).toBe(200);
  });
});
