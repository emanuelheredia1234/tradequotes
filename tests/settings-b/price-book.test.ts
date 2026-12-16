import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { resetRateLimits } from "@/server/security/rate-limit";
import { getPack, listPacks, packServiceValues } from "@/server/trades";
import { parseServiceFields } from "@/server/services/schema";
import { listPriceBook } from "@/server/services/price-book";
import { GET as listRoute, PATCH as pricesRoute, POST as createRoute } from "@/app/api/app/services/route";
import { DELETE as deleteRoute, GET as getRoute, PATCH as patchRoute } from "@/app/api/app/services/[id]/route";
import { POST as reorderRoute } from "@/app/api/app/services/reorder/route";
import { POST as resetRoute } from "@/app/api/app/services/reset/route";
import type { PriceBookService, ServiceFields } from "@/lib/dto/price-book";
import type { ServiceQuestion } from "@/lib/types";
import { addLead, call, createTenant, type Tenant } from "./helpers";

let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  acme = await createTenant("Acme Kitchens");
  rival = await createTenant("Rival Baths");
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await closeDb();
});

function blank(overrides: Partial<ServiceFields> = {}): ServiceFields {
  return {
    name: "Grout Repair",
    description: "Clean, repair and seal tile grout.",
    unit: "sqft",
    unitLabel: "per sq ft",
    priceLowCents: 400,
    priceHighCents: 900,
    minChargeCents: 25_000,
    defaultQty: 60,
    durationHint: "1 day",
    urgent: false,
    bookingMode: "visit",
    questions: [],
    ...overrides,
  };
}

async function create(t: Tenant, service: unknown) {
  return call<{ service: PriceBookService }>(createRoute, { method: "POST", path: "/api/app/services", cookie: t.cookie, body: { source: "blank", service } });
}

async function patch(t: Tenant, id: string, body: unknown) {
  return call<{ service: PriceBookService }>(patchRoute, { method: "PATCH", path: `/api/app/services/${id}`, cookie: t.cookie, body, params: { id } });
}

describe("GET /api/app/services", () => {
  it("lists the business's own services in order, with how many requests refer to each", async () => {
    const t = await createTenant("List Co");
    const [first] = await listPriceBook(t.business.id);
    await addLead(t.business, first.id);
    await addLead(t.business, first.id);
    const res = await call<{ services: PriceBookService[] }>(listRoute, { method: "GET", path: "/api/app/services", cookie: t.cookie });
    expect(res.status).toBe(200);
    expect(res.data.services.map((s) => s.key)).toEqual(getPack("kitchen-bath-remodeling").services.map((s) => s.key));
    expect(res.data.services[0].requestCount).toBe(2);
    expect(res.data.services[1].requestCount).toBe(0);
    expect(res.data.services.every((s, i) => s.sort === i)).toBe(true);
  });

  it("asks for sign-in without a session", async () => {
    const res = await call(listRoute, { method: "GET", path: "/api/app/services" });
    expect(res.status).toBe(401);
  });
});

describe("POST /api/app/services (blank)", () => {
  it("creates a switched-on service at the end with a key from its name and generated question keys", async () => {
    const res = await create(acme, {
      ...blank(),
      questions: [
        { type: "number", label: "How many square feet?", role: "quantity", unit: "sq ft", min: 10, max: 2000, required: true },
        {
          type: "select",
          label: "What shape is the grout in?",
          options: [
            { label: "Just dirty", multiply: 0.8 },
            { label: "Cracked or missing", addLow: 100, addHigh: 250 },
          ],
        },
        { type: "boolean", label: "Do you want it sealed?", whenTrue: { addLow: 50, addHigh: 120 } },
        { type: "text", label: "Anything else?" },
      ],
    });
    expect(res.status).toBe(200);
    const service = res.data.service;
    expect(service.key).toBe("grout-repair");
    expect(service.active).toBe(true);
    expect(service.sort).toBe(getPack("kitchen-bath-remodeling").services.length);
    expect(service.questions.map((q) => q.key)).toEqual(["how_many_square_feet", "what_shape_is_the_grout_in", "do_you_want_it_sealed", "anything_else"]);
    const select = service.questions[1] as Extract<ServiceQuestion, { type: "select" }>;
    expect(select.options.map((o) => o.value)).toEqual(["just-dirty", "cracked-or-missing"]);
    expect(select.options[1]).toEqual({ value: "cracked-or-missing", label: "Cracked or missing", addLow: 100, addHigh: 250 });
  });

  it("gives a second service with the same name its own key", async () => {
    const a = await create(acme, blank({ name: "Shower Caulking" }));
    const b = await create(acme, blank({ name: "Shower Caulking" }));
    expect(a.data.service.key).toBe("shower-caulking");
    expect(b.data.service.key).toBe("shower-caulking-2");
  });

  const invalid: [string, unknown, string][] = [
    ["an empty name", blank({ name: "  " }), "service.name"],
    ["a negative price", blank({ priceLowCents: -100 }), "service.priceLowCents"],
    ["fractional cents", { ...blank(), priceLowCents: 10.5 }, "service.priceLowCents"],
    ["a negative minimum charge", blank({ minChargeCents: -1 }), "service.minChargeCents"],
    ["a low price above the high price", blank({ priceLowCents: 1000, priceHighCents: 900 }), "service.priceHighCents"],
    ["a zero typical size", blank({ defaultQty: 0 }), "service.defaultQty"],
    ["an unknown unit", { ...blank(), unit: "acre" }, "service.unit"],
    ["an unknown field", { ...blank(), color: "red" }, "service"],
    ["a choice question with one choice", blank({ questions: [{ type: "select", key: "size", label: "Size?", options: [{ value: "big", label: "Big" }] }] }), "service.questions.0.options"],
    [
      "two questions with the same key",
      blank({
        questions: [
          { type: "text", key: "notes", label: "Notes" },
          { type: "text", key: "notes", label: "More notes" },
        ],
      }),
      "service.questions.1.key",
    ],
    [
      "two choices with the same key",
      blank({ questions: [{ type: "select", key: "size", label: "Size?", options: [{ value: "big", label: "Big" }, { value: "big", label: "Bigger" }] }] }),
      "service.questions.0.options.1.value",
    ],
    [
      "two questions that set the quantity",
      blank({
        questions: [
          { type: "number", key: "area", label: "Area", role: "quantity" },
          { type: "select", key: "size", label: "Size?", options: [{ value: "small", label: "Small", qty: 20 }, { value: "large", label: "Large", qty: 80 }] },
        ],
      }),
      "service.questions.1",
    ],
    [
      "a choice that sets a zero quantity",
      blank({ questions: [{ type: "select", key: "size", label: "Size?", options: [{ value: "a", label: "A", qty: 0 }, { value: "b", label: "B", qty: 10 }] }] }),
      "service.questions.0.options.0.qty",
    ],
    [
      "an added amount whose low end is above its high end",
      blank({ questions: [{ type: "select", key: "size", label: "Size?", options: [{ value: "a", label: "A", addLow: 300, addHigh: 100 }, { value: "b", label: "B" }] }] }),
      "service.questions.0.options.0.addHigh",
    ],
    [
      "an added amount with only one end",
      blank({ questions: [{ type: "boolean", key: "haul", label: "Haul away?", whenTrue: { addLow: 100 } }] }),
      "service.questions.0.whenTrue.addHigh",
    ],
    ["a negative added amount", blank({ questions: [{ type: "boolean", key: "haul", label: "Haul away?", whenTrue: { addLow: -5, addHigh: 10 } }] }), "service.questions.0.whenTrue.addLow"],
    ["a yes or no that sets the quantity", blank({ questions: [{ type: "boolean", key: "big", label: "Big?", whenTrue: { qty: 10 } }] }), "service.questions.0.whenTrue.qty"],
    ["a multiplier beyond the bounds", blank({ questions: [{ type: "boolean", key: "rush", label: "Rush?", whenTrue: { multiply: 40 } }] }), "service.questions.0.whenTrue.multiply"],
    ["a number question whose largest answer is not above its smallest", blank({ questions: [{ type: "number", key: "rooms", label: "Rooms", min: 5, max: 5 }] }), "service.questions.0.max"],
    ["an empty question", blank({ questions: [{ type: "text", key: "notes", label: "" }] }), "service.questions.0.label"],
    ["a badly formed key", blank({ questions: [{ type: "text", key: "Bad Key", label: "Notes" }] }), "service.questions.0.key"],
    ["too many questions", blank({ questions: Array.from({ length: 9 }, (_, i) => ({ type: "text" as const, key: `q${i}`, label: `Q ${i}` })) }), "service.questions"],
  ];

  it.each(invalid)("refuses %s", async (_name, service, field) => {
    const res = await create(acme, service);
    expect(res.status).toBe(400);
    expect(Object.keys(res.error?.fields ?? {})).toContain(field);
  });

  it("accepts every service of every standard trade list unchanged", () => {
    for (const pack of listPacks()) {
      for (const [i, s] of pack.services.entries()) {
        // The key and sort order are set by the price book, not typed by the contractor.
        const fields = Object.fromEntries(Object.entries(packServiceValues(s, i)).filter(([name]) => name !== "key" && name !== "sort"));
        expect(() => parseServiceFields(fields), `${pack.id}/${s.key}`).not.toThrow();
        expect(parseServiceFields(fields).questions).toEqual(s.questions);
      }
    }
  });
});

describe("PATCH /api/app/services/[id]", () => {
  it("keeps the service key and question keys when names and labels change", async () => {
    const made = (
      await create(acme, {
        ...blank({ name: "Tile Cleaning" }),
        questions: [{ type: "select", label: "How dirty is it?", options: [{ label: "A little" }, { label: "Very", multiply: 1.3 }] }],
      })
    ).data.service;
    const question = made.questions[0] as Extract<ServiceQuestion, { type: "select" }>;
    const edited = await patch(acme, made.id, {
      name: "Deep Tile Cleaning",
      questions: [
        {
          ...question,
          label: "How much grime is there?",
          options: [{ ...question.options[0], label: "Light" }, { ...question.options[1], label: "Heavy" }, { label: "Stained", multiply: 1.6 }],
        },
        { type: "boolean", label: "Pets in the home?" },
      ],
    });
    expect(edited.status).toBe(200);
    const saved = edited.data.service;
    expect(saved.key).toBe("tile-cleaning");
    expect(saved.name).toBe("Deep Tile Cleaning");
    expect(saved.questions[0].key).toBe("how_dirty_is_it");
    expect(saved.questions[0].label).toBe("How much grime is there?");
    const options = (saved.questions[0] as Extract<ServiceQuestion, { type: "select" }>).options;
    expect(options.map((o) => o.value)).toEqual(["a-little", "very", "stained"]);
    expect(saved.questions[1].key).toBe("pets_in_the_home");
  });

  it("checks the merged service, so a low price above the stored high price is refused", async () => {
    const made = (await create(acme, blank({ name: "Patch Check", priceLowCents: 500, priceHighCents: 800 }))).data.service;
    const res = await patch(acme, made.id, { priceLowCents: 900 });
    expect(res.status).toBe(400);
    expect(res.error?.fields).toHaveProperty("priceHighCents");
    const ok = await patch(acme, made.id, { priceLowCents: 600, priceHighCents: 950 });
    expect(ok.data.service).toMatchObject({ priceLowCents: 600, priceHighCents: 950 });
  });

  it("switches a service off and on without touching its fields", async () => {
    const made = (await create(acme, blank({ name: "Switch Me" }))).data.service;
    const off = await patch(acme, made.id, { active: false });
    expect(off.data.service.active).toBe(false);
    expect(off.data.service.priceLowCents).toBe(made.priceLowCents);
    expect((await patch(acme, made.id, { active: true })).data.service.active).toBe(true);
  });

  it("refuses fields it does not know", async () => {
    const made = (await create(acme, blank({ name: "Strict" }))).data.service;
    const res = await patch(acme, made.id, { key: "new-key" });
    expect(res.status).toBe(400);
  });
});

describe("PATCH /api/app/services (several prices)", () => {
  it("saves every price at once", async () => {
    const t = await createTenant("Bulk Co");
    const [a, b] = await listPriceBook(t.business.id);
    const res = await call<{ services: PriceBookService[] }>(pricesRoute, {
      method: "PATCH",
      path: "/api/app/services",
      cookie: t.cookie,
      body: { updates: [{ id: a.id, priceLowCents: 111_00, priceHighCents: 222_00 }, { id: b.id, priceLowCents: 333_00, priceHighCents: 444_00, active: false }] },
    });
    expect(res.status).toBe(200);
    const byId = new Map(res.data.services.map((s) => [s.id, s]));
    expect(byId.get(a.id)).toMatchObject({ priceLowCents: 111_00, priceHighCents: 222_00, active: true });
    expect(byId.get(b.id)).toMatchObject({ priceLowCents: 333_00, priceHighCents: 444_00, active: false });
  });

  it("saves nothing when one row is wrong, and says which", async () => {
    const t = await createTenant("Bulk Wrong Co");
    const [a, b] = await listPriceBook(t.business.id);
    const res = await call(pricesRoute, {
      method: "PATCH",
      path: "/api/app/services",
      cookie: t.cookie,
      body: { updates: [{ id: a.id, priceLowCents: 1, priceHighCents: 2 }, { id: b.id, priceLowCents: 500, priceHighCents: 400 }] },
    });
    expect(res.status).toBe(400);
    expect(res.error?.fields).toHaveProperty(["updates.1.priceHighCents"]);
    expect((await listPriceBook(t.business.id))[0].priceLowCents).toBe(a.priceLowCents);
  });
});

describe("POST /api/app/services (copy and trade lists)", () => {
  it("copies a service right after the original, switched off, with its own key", async () => {
    const t = await createTenant("Copy Co");
    const before = await listPriceBook(t.business.id);
    const res = await call<{ service: PriceBookService }>(createRoute, { method: "POST", path: "/api/app/services", cookie: t.cookie, body: { source: "copy", id: before[1].id } });
    expect(res.status).toBe(200);
    expect(res.data.service).toMatchObject({ name: `${before[1].name} (copy)`, active: false, sort: 2, questions: before[1].questions, priceLowCents: before[1].priceLowCents });
    expect(res.data.service.key).not.toBe(before[1].key);
    const after = await listPriceBook(t.business.id);
    expect(after.map((s) => s.id)).toEqual([before[0].id, before[1].id, res.data.service.id, ...before.slice(2).map((s) => s.id)]);
    expect(after.map((s) => s.sort)).toEqual(after.map((_, i) => i));
  });

  it("adds services from another trade's list and skips ones already in the price book", async () => {
    const t = await createTenant("Trade Co");
    const flooring = getPack("flooring").services;
    const own = getPack("kitchen-bath-remodeling").services;
    const res = await call<{ added: PriceBookService[]; skipped: string[] }>(createRoute, {
      method: "POST",
      path: "/api/app/services",
      cookie: t.cookie,
      body: { source: "trade", tradeId: "flooring", keys: [flooring[0].key, flooring[1].key] },
    });
    expect(res.status).toBe(200);
    expect(res.data.added.map((s) => s.key)).toEqual([flooring[0].key, flooring[1].key]);
    expect(res.data.added[0]).toMatchObject({ priceLowCents: flooring[0].priceLow * 100, priceHighCents: flooring[0].priceHigh * 100, sort: own.length, active: true });
    const again = await call<{ added: PriceBookService[]; skipped: string[] }>(createRoute, {
      method: "POST",
      path: "/api/app/services",
      cookie: t.cookie,
      body: { source: "trade", tradeId: "flooring", keys: [flooring[0].key] },
    });
    expect(again.data.added).toEqual([]);
    expect(again.data.skipped).toEqual([flooring[0].key]);
  });

  it("refuses unknown trades and services that are not on the list", async () => {
    const bad = await call(createRoute, { method: "POST", path: "/api/app/services", cookie: acme.cookie, body: { source: "trade", tradeId: "moon-mining", keys: ["x"] } });
    expect(bad.status).toBe(400);
    const wrong = await call(createRoute, { method: "POST", path: "/api/app/services", cookie: acme.cookie, body: { source: "trade", tradeId: "flooring", keys: ["not-a-service"] } });
    expect(wrong.status).toBe(400);
  });
});

describe("DELETE /api/app/services/[id]", () => {
  it("deletes a service no request refers to", async () => {
    const made = (await create(acme, blank({ name: "Delete Me" }))).data.service;
    const res = await call<{ outcome: string }>(deleteRoute, { method: "DELETE", path: `/api/app/services/${made.id}`, cookie: acme.cookie, params: { id: made.id } });
    expect(res.data.outcome).toBe("deleted");
    const db = await getDb();
    expect(await db.select().from(schema.services).where(eq(schema.services.id, made.id))).toEqual([]);
  });

  it("switches a service off instead when requests refer to it, and says how many", async () => {
    const made = (await create(acme, blank({ name: "Keep Me" }))).data.service;
    await addLead(acme.business, made.id, made.name);
    const res = await call<{ outcome: string; requestCount: number; service: PriceBookService }>(deleteRoute, {
      method: "DELETE",
      path: `/api/app/services/${made.id}`,
      cookie: acme.cookie,
      params: { id: made.id },
    });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ outcome: "switched_off", requestCount: 1, service: { id: made.id, active: false } });
  });
});

describe("POST /api/app/services/reorder", () => {
  it("stores the new order", async () => {
    const t = await createTenant("Order Co");
    const ids = (await listPriceBook(t.business.id)).map((s) => s.id);
    const reversed = [...ids].reverse();
    const res = await call<{ services: PriceBookService[] }>(reorderRoute, { method: "POST", path: "/api/app/services/reorder", cookie: t.cookie, body: { ids: reversed } });
    expect(res.status).toBe(200);
    expect(res.data.services.map((s) => s.id)).toEqual(reversed);
  });

  it("refuses a list that leaves a service out or repeats one", async () => {
    const t = await createTenant("Order Gap Co");
    const ids = (await listPriceBook(t.business.id)).map((s) => s.id);
    expect((await call(reorderRoute, { method: "POST", path: "/api/app/services/reorder", cookie: t.cookie, body: { ids: ids.slice(1) } })).status).toBe(409);
    expect((await call(reorderRoute, { method: "POST", path: "/api/app/services/reorder", cookie: t.cookie, body: { ids: [ids[0], ...ids.slice(0, -1)] } })).status).toBe(409);
  });
});

describe("POST /api/app/services/reset", () => {
  it("needs an explicit confirmation", async () => {
    const res = await call(resetRoute, { method: "POST", path: "/api/app/services/reset", cookie: acme.cookie, body: {} });
    expect(res.status).toBe(400);
  });

  it("restores the standard list, keeping services that requests refer to", async () => {
    const t = await createTenant("Reset Co");
    const pack = getPack("kitchen-bath-remodeling").services;
    const [first, second] = await listPriceBook(t.business.id);
    await patch(t, first.id, { priceLowCents: 1, priceHighCents: 2, name: "Renamed" });
    await addLead(t.business, first.id);
    await patch(t, second.id, { priceLowCents: 1, priceHighCents: 2 });
    const custom = (await create(t, blank({ name: "My Own Thing" }))).data.service;
    const referencedCustom = (await create(t, blank({ name: "Old Special" }))).data.service;
    await addLead(t.business, referencedCustom.id);

    const res = await call<{ services: PriceBookService[]; keptOff: number }>(resetRoute, { method: "POST", path: "/api/app/services/reset", cookie: t.cookie, body: { confirm: true } });
    expect(res.status).toBe(200);
    expect(res.data.keptOff).toBe(1);
    const services = res.data.services;
    expect(services.map((s) => s.key)).toEqual([...pack.map((s) => s.key), referencedCustom.key]);
    // The referenced standard service keeps its id (requests stay linked) but gets the standard values back.
    expect(services[0]).toMatchObject({ id: first.id, name: pack[0].name, priceLowCents: pack[0].priceLow * 100, active: true, requestCount: 1 });
    expect(services[1]).toMatchObject({ priceLowCents: pack[1].priceLow * 100 });
    expect(services.find((s) => s.id === custom.id)).toBeUndefined();
    expect(services.at(-1)).toMatchObject({ id: referencedCustom.id, active: false });
  });
});

describe("tenant isolation", () => {
  it("never lets one business read or change another's services", async () => {
    const theirs = (await listPriceBook(rival.business.id))[0];
    const mine = await listPriceBook(acme.business.id);
    const path = `/api/app/services/${theirs.id}`;

    expect((await call(getRoute, { method: "GET", path, cookie: acme.cookie, params: { id: theirs.id } })).status).toBe(404);
    expect((await call(patchRoute, { method: "PATCH", path, cookie: acme.cookie, body: { priceLowCents: 1 }, params: { id: theirs.id } })).status).toBe(404);
    expect((await call(deleteRoute, { method: "DELETE", path, cookie: acme.cookie, params: { id: theirs.id } })).status).toBe(404);
    expect((await call(createRoute, { method: "POST", path: "/api/app/services", cookie: acme.cookie, body: { source: "copy", id: theirs.id } })).status).toBe(404);
    expect(
      (
        await call(pricesRoute, {
          method: "PATCH",
          path: "/api/app/services",
          cookie: acme.cookie,
          body: { updates: [{ id: mine[0].id, priceLowCents: 5, priceHighCents: 6 }, { id: theirs.id, priceLowCents: 5, priceHighCents: 6 }] },
        })
      ).status,
    ).toBe(404);
    expect((await call(reorderRoute, { method: "POST", path: "/api/app/services/reorder", cookie: acme.cookie, body: { ids: [...mine.map((s) => s.id).slice(1), theirs.id] } })).status).toBe(409);

    const list = await call<{ services: PriceBookService[] }>(listRoute, { method: "GET", path: "/api/app/services", cookie: acme.cookie });
    expect(list.data.services.some((s) => s.id === theirs.id)).toBe(false);

    // Nothing of theirs changed, and the mixed price update did not touch ours either.
    const after = (await listPriceBook(rival.business.id))[0];
    expect(after).toEqual(theirs);
    expect((await listPriceBook(acme.business.id))[0].priceLowCents).toBe(mine[0].priceLowCents);
  });

  it("resets only the signed-in business's price book", async () => {
    const before = await listPriceBook(rival.business.id);
    await call(resetRoute, { method: "POST", path: "/api/app/services/reset", cookie: acme.cookie, body: { confirm: true } });
    expect(await listPriceBook(rival.business.id)).toEqual(before);
  });
});
