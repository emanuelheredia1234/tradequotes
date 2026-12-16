import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/server/db/client";
import { resetRateLimits } from "@/server/security/rate-limit";
import { updateOperations } from "@/server/settings/operations";
import { getPack, pricedPackService } from "@/server/trades";
import { buildTiers, priceService, totalEstimate, type AnswerMap } from "@/server/estimate/engine";
import { POST as previewRoute } from "@/app/api/app/services/preview/route";
import type { PricePreview, ServiceFields } from "@/lib/dto/price-book";
import { defaultSettings } from "@/lib/defaults";
import type { ServiceQuestion, TradePackService } from "@/lib/types";
import { call, createTenant, type Tenant } from "./helpers";

let acme: Tenant;

beforeAll(async () => {
  acme = await createTenant("Preview Co");
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await closeDb();
});

/** Small deterministic generator so a failure can be replayed. */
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

function fieldsOf(s: TradePackService): ServiceFields {
  return {
    name: s.name,
    description: s.description,
    unit: s.unit,
    unitLabel: s.unitLabel,
    priceLowCents: s.priceLow * 100,
    priceHighCents: s.priceHigh * 100,
    minChargeCents: s.minCharge * 100,
    defaultQty: s.defaultQty,
    durationHint: s.durationHint,
    urgent: s.urgent,
    bookingMode: "visit",
    questions: s.questions,
  };
}

function randomAnswers(questions: ServiceQuestion[], next: () => number): AnswerMap & Record<string, string | number | boolean> {
  const answers: Record<string, string | number | boolean> = {};
  for (const q of questions) {
    // Leave some questions blank, as customers skip optional ones.
    if (next() < 0.15) continue;
    if (q.type === "select") answers[q.key] = q.options[Math.floor(next() * q.options.length)].value;
    else if (q.type === "boolean") answers[q.key] = next() < 0.5;
    else if (q.type === "number") {
      const min = q.min ?? 1;
      const max = q.max ?? 5000;
      answers[q.key] = Math.max(min, Math.round(min + next() * (max - min)));
    } else answers[q.key] = "Some words about the job";
  }
  return answers;
}

async function preview(service: ServiceFields, answers: Record<string, string | number | boolean>) {
  return call<{ preview: PricePreview }>(previewRoute, { method: "POST", path: "/api/app/services/preview", cookie: acme.cookie, body: { service, answers } });
}

describe("POST /api/app/services/preview", () => {
  it("equals the estimate engine for the same answers, over many services and random answers", async () => {
    const next = rng(20261216);
    const services = [...getPack("kitchen-bath-remodeling").services, ...getPack("flooring").services, ...getPack("plumbing").services];
    for (const pack of services) {
      const engineService = pricedPackService(pack);
      for (let round = 0; round < 6; round++) {
        const answers = randomAnswers(pack.questions, next);
        const res = await preview(fieldsOf(pack), answers);
        expect(res.status, `${pack.key} ${JSON.stringify(answers)}`).toBe(200);
        const exact = priceService(engineService, answers);
        const total = totalEstimate([{ service: engineService, answers }]);
        expect(res.data.preview).toMatchObject({
          exactLowCents: exact.lowCents,
          exactHighCents: exact.highCents,
          quantity: exact.quantity,
          quantitySource: exact.quantitySource,
          atMinimum: exact.atMinimum,
          lowCents: total.totalLowCents,
          highCents: total.totalHighCents,
        });
        expect(res.data.preview.tiers).toEqual(buildTiers(engineService, answers));
      }
    }
  });

  it("prices unsaved edits, such as a new low price and a new question", async () => {
    const base = fieldsOf(getPack("kitchen-bath-remodeling").services[0]);
    const edited: ServiceFields = {
      ...base,
      priceLowCents: 12_000_00,
      questions: [...base.questions, { type: "boolean", key: "permit", label: "Need a permit?", whenTrue: { addLow: 400, addHigh: 800 } }],
    };
    const answers = { bathroom_size: "full-bath", scope: "full-remodel", finish_level: "mid-range", permit: true };
    const res = await preview(edited, answers);
    const engine = priceService({ key: "x", name: edited.name, unit: edited.unit, unitLabel: edited.unitLabel, priceLowCents: edited.priceLowCents, priceHighCents: edited.priceHighCents, minChargeCents: edited.minChargeCents, defaultQty: edited.defaultQty, questions: edited.questions }, answers);
    expect(res.data.preview.exactLowCents).toBe(engine.lowCents);
    expect(engine.lowCents).toBe(12_000_00 + 400_00);
  });

  it("reports answers the quote form would refuse, by question", async () => {
    const service = fieldsOf(getPack("kitchen-bath-remodeling").services[0]);
    const res = await preview(service, { bathroom_size: "castle" });
    expect(res.data.preview.answerErrors).toMatchObject({ bathroom_size: "Choose one of the options.", scope: "Please answer this question." });
  });

  it("leaves out good / better / best options when the business does not show them", async () => {
    const t = await createTenant("No Tiers Co");
    await updateOperations(t.business.id, { section: "estimate", data: { ...defaultSettings().estimate, showTiers: false } });
    const service = fieldsOf(getPack("kitchen-bath-remodeling").services[0]);
    const res = await call<{ preview: PricePreview }>(previewRoute, { method: "POST", path: "/api/app/services/preview", cookie: t.cookie, body: { service, answers: {} } });
    expect(res.data.preview.tiers).toEqual([]);
    expect((await preview(service, {})).data.preview.tiers.length).toBe(3);
  });

  it("answers with the editor's field paths when the draft itself is not valid", async () => {
    const service = { ...fieldsOf(getPack("flooring").services[0]), priceHighCents: 1 };
    const res = await preview(service, {});
    expect(res.status).toBe(400);
    expect(res.error?.fields).toHaveProperty(["service.priceHighCents"]);
  });

  it("needs a signed-in contractor", async () => {
    const res = await call(previewRoute, { method: "POST", path: "/api/app/services/preview", body: { service: fieldsOf(getPack("flooring").services[0]), answers: {} } });
    expect(res.status).toBe(401);
  });
});
