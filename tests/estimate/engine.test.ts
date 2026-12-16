import { describe, expect, it } from "vitest";
import {
  COMPLEXITY_MAX,
  buildTiers,
  describeAnswers,
  matchEmergency,
  priceService,
  sumLineItems,
  tierQuestion,
  totalEstimate,
  validateAnswers,
  type PricedService,
} from "@/server/estimate/engine";
import { roundRange } from "@/lib/format";
import { detectTrade, getPack, listPacks, pricedPackService } from "@/server/trades";

const roof: PricedService = {
  key: "roof-replacement",
  name: "Roof Replacement",
  unit: "square",
  unitLabel: "per square",
  priceLowCents: 45_000,
  priceHighCents: 65_000,
  minChargeCents: 500_000,
  defaultQty: 22,
  questions: [
    {
      key: "home_size",
      label: "How big is your home?",
      type: "select",
      required: true,
      options: [
        { value: "small", label: "Small", qty: 14 },
        { value: "average", label: "Average", qty: 22 },
        { value: "large", label: "Large", qty: 34 },
      ],
    },
    {
      key: "material",
      label: "Which roofing material?",
      type: "select",
      options: [
        { value: "asphalt", label: "Asphalt shingles", multiply: 1 },
        { value: "architectural", label: "Architectural shingles", multiply: 1.25 },
        { value: "metal", label: "Standing-seam metal", multiply: 2.3 },
        { value: "tile", label: "Tile", multiply: 3 },
      ],
    },
    { key: "tear_off", label: "Remove the old roof?", type: "boolean", whenTrue: { addLow: 1000, addHigh: 2500 } },
  ],
};

const fence: PricedService = {
  key: "fence",
  name: "Fence Installation",
  unit: "linear_ft",
  unitLabel: "per linear ft",
  priceLowCents: 2_500,
  priceHighCents: 4_500,
  minChargeCents: 150_000,
  defaultQty: 150,
  questions: [{ key: "length", label: "How many feet of fence?", type: "number", unit: "ft", min: 10, max: 5000, role: "quantity" }],
};

describe("priceService", () => {
  it("multiplies quantity by the unit range", () => {
    const p = priceService(fence, { length: 200 });
    expect(p).toMatchObject({ quantity: 200, quantitySource: "answer", lowCents: 500_000, highCents: 900_000, atMinimum: false });
  });

  it("falls back to the default quantity and says so", () => {
    const p = priceService(fence, {});
    expect(p.quantity).toBe(150);
    expect(p.quantitySource).toBe("default");
  });

  it("takes quantity from a size band and applies option and boolean effects in order", () => {
    const p = priceService(roof, { home_size: "large", material: "metal", tear_off: true });
    expect(p.quantity).toBe(34);
    expect(p.quantitySource).toBe("option");
    expect(p.lowCents).toBe(Math.round(34 * 45_000 * 2.3 + 100_000));
    expect(p.highCents).toBe(Math.round(34 * 65_000 * 2.3 + 250_000));
  });

  it("never prices below the minimum charge and keeps high at or above low", () => {
    const p = priceService(fence, { length: 10 });
    expect(p.lowCents).toBe(150_000);
    expect(p.highCents).toBe(150_000);
    expect(p.atMinimum).toBe(true);
  });

  it("bounds the complexity factor", () => {
    const base = priceService(fence, { length: 200 });
    const wild = priceService(fence, { length: 200 }, { complexity: 50 });
    expect(wild.lowCents).toBe(Math.round(base.lowCents * COMPLEXITY_MAX));
    const negative = priceService(fence, { length: 200 }, { complexity: -3 });
    expect(negative.lowCents).toBeLessThan(base.lowCents);
    expect(negative.lowCents).toBeGreaterThan(0);
  });

  it("lets an explicit quantity override the answers, ignoring nonsense values", () => {
    expect(priceService(fence, { length: 200 }, { quantity: 80 }).quantity).toBe(80);
    expect(priceService(fence, { length: 200 }, { quantity: -5 }).quantity).toBe(200);
    expect(priceService(fence, { length: 200 }, { quantity: Number.NaN }).quantity).toBe(200);
  });

  it("ignores unknown option values and stray keys", () => {
    const p = priceService(roof, { home_size: "mansion", material: "gold", other: 5 });
    expect(p.quantitySource).toBe("default");
    expect(p.lowCents).toBe(22 * 45_000);
  });
});

describe("validateAnswers", () => {
  it("coerces strings, bounds numbers and reports required blanks", () => {
    expect(validateAnswers(fence, { length: "1,250" }).answers).toEqual({ length: 1250 });
    expect(validateAnswers(fence, { length: "3" }).errors.length).toMatch(/between/);
    expect(validateAnswers(fence, { length: "abc" }).errors.length).toMatch(/number/);
    const r = validateAnswers(roof, { material: "metal", tear_off: "yes", injected: "x" });
    expect(r.errors).toEqual({ home_size: "Please answer this question." });
    expect(r.answers).toEqual({ material: "metal", tear_off: true });
  });

  it("rejects select values that are not options", () => {
    expect(validateAnswers(roof, { home_size: "average", material: "<script>" }).errors.material).toBeTruthy();
  });
});

describe("describeAnswers", () => {
  it("renders labels a customer and contractor can read", () => {
    const d = describeAnswers(roof, { home_size: "large", material: "metal", tear_off: false });
    expect(d.map((a) => a.display)).toEqual(["Large", "Standing-seam metal", "No"]);
    expect(describeAnswers(fence, { length: 1200 })[0].display).toBe("1,200 ft");
  });
});

describe("tiers", () => {
  it("finds the grade question, not the size question", () => {
    expect(tierQuestion(roof)?.key).toBe("material");
    expect(tierQuestion(fence)).toBeNull();
  });

  it("offers cheapest, the customer's choice and priciest, in price order", () => {
    const tiers = buildTiers(roof, { home_size: "average", material: "architectural" });
    expect(tiers.map((t) => t.key)).toEqual(["asphalt", "architectural", "tile"]);
    expect(tiers.find((t) => t.selected)?.key).toBe("architectural");
    expect(tiers[0].totalLowCents).toBeLessThan(tiers[1].totalLowCents);
    expect(tiers[1].totalLowCents).toBeLessThan(tiers[2].totalLowCents);
  });

  it("uses the middle option when the customer picked an extreme or nothing", () => {
    expect(buildTiers(roof, { home_size: "average" }).map((t) => t.key)).toEqual(["asphalt", "architectural", "tile"]);
    const picked = buildTiers(roof, { home_size: "average", material: "tile" });
    expect(picked).toHaveLength(3);
    expect(picked[2].selected).toBe(true);
  });
});

describe("totalEstimate", () => {
  it("sums lines and custom items, rounds once, and flags assumed quantities", () => {
    const t = totalEstimate([{ service: fence, answers: {} }], [{ name: "Gate", description: "Double gate", lowCents: 40_000, highCents: 90_000 }]);
    expect(t.assumedQuantity).toBe(true);
    expect(t.lineItems).toHaveLength(2);
    expect(t.lineItems[1].basis).toBe("custom");
    const raw = { low: 150 * 2_500 + 40_000, high: 150 * 4_500 + 90_000 };
    expect({ lowCents: t.totalLowCents, highCents: t.totalHighCents }).toEqual(roundRange(raw.low, raw.high));
    expect(t.spread).toBeCloseTo(t.totalHighCents / t.totalLowCents);
  });

  it("does not flag assumed quantity for per-job services", () => {
    const job: PricedService = { ...fence, unit: "job", unitLabel: "per job", defaultQty: 1, questions: [] };
    expect(totalEstimate([{ service: job, answers: {} }]).assumedQuantity).toBe(false);
  });

  it("recomputes totals from hand-edited line items", () => {
    const expected = roundRange(123_456, 123_456);
    expect(sumLineItems([{ totalLowCents: 123_456, totalHighCents: 100 }])).toEqual({
      totalLowCents: expected.lowCents,
      totalHighCents: expected.highCents,
    });
  });
});

describe("roundRange", () => {
  it("rounds to $50 under $2,000 and $100 above, low down and high up", () => {
    expect(roundRange(123_400, 187_600)).toEqual({ lowCents: 120_000, highCents: 190_000 });
    expect(roundRange(483_300, 716_700)).toEqual({ lowCents: 480_000, highCents: 720_000 });
  });

  it("keeps tiny jobs above zero and high at or above low", () => {
    const r = roundRange(3_000, 3_200);
    expect(r.lowCents).toBeGreaterThan(0);
    expect(r.highCents).toBeGreaterThanOrEqual(r.lowCents);
  });
});

describe("matchEmergency", () => {
  it("matches whole phrases regardless of case and punctuation", () => {
    expect(matchEmergency("Help!! I SMELL GAS near the furnace", ["smell gas", "burst pipe"])).toBe("smell gas");
    expect(matchEmergency("My gasket smells odd", ["smell gas"])).toBeNull();
    expect(matchEmergency("", ["fire"])).toBeNull();
  });
});

describe("trade packs", () => {
  it("loads and validates every pack, with general last", () => {
    const all = listPacks();
    expect(all.length).toBeGreaterThan(0);
    expect(all[all.length - 1].id).toBe("general");
    expect(getPack("does-not-exist").id).toBe("general");
  });

  it("prices every service of every pack to a sane, ordered range for every answer combination", () => {
    for (const pack of listPacks()) {
      for (const service of pack.services) {
        const priced = pricedPackService(service);
        const selects = priced.questions.filter((q) => q.type === "select");
        const combos: Record<string, string>[] = [{}];
        for (const q of selects) {
          if (q.type !== "select") continue;
          const next: Record<string, string>[] = [];
          for (const c of combos) for (const o of q.options) next.push({ ...c, [q.key]: o.value });
          combos.splice(0, combos.length, ...next.slice(0, 400));
        }
        for (const combo of combos) {
          const p = priceService(priced, combo);
          const label = `${pack.id}/${service.key} ${JSON.stringify(combo)}`;
          expect(p.lowCents, label).toBeGreaterThanOrEqual(2_500);
          expect(p.highCents, label).toBeGreaterThanOrEqual(p.lowCents);
          expect(p.highCents, label).toBeLessThan(50_000_000);
        }
      }
    }
  });

  it("detects a trade from website-like text", () => {
    const all = listPacks().filter((p) => p.id !== "general");
    for (const pack of all) {
      const text = `Welcome to our company. We offer ${pack.aliases.slice(0, 4).join(", ")} for homeowners.`;
      expect(detectTrade(text)[0]?.id, pack.id).toBe(pack.id);
    }
    expect(detectTrade("We sell bicycles and coffee.")).toEqual([]);
  });
});
