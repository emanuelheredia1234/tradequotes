import "server-only";
import { and, asc, count, eq, inArray, isNotNull, max } from "drizzle-orm";
import { MAX_SERVICES, slugKeyFrom, type PriceBookService, type PriceUpdate, type ServiceFields, type TradeCatalogEntry } from "@/lib/dto/price-book";
import { dollarsToCents } from "@/lib/format";
import { newId } from "@/lib/ids";
import { getDb, schema, type DbOrTx, type Tx } from "../db/client";
import type { Business, Service } from "../db/schema";
import { badRequest, conflict, notFound } from "../http/errors";
import { getPack, isKnownTrade, listPacks, packServiceValues } from "../trades";
import { parseServiceFields, type ServicePatch } from "./schema";

/**
 * The contractor's price book. Every function takes the business id from the
 * signed-in session and filters by it, so one business can never read or
 * change another's services: an id that belongs elsewhere answers 404.
 *
 * Writes that depend on the whole list (new keys, order, reset) lock the
 * business row first, so two tabs saving at once cannot produce duplicate keys
 * or interleaved sort orders.
 */

async function lockBusiness(tx: Tx, businessId: string): Promise<void> {
  const [row] = await tx.select({ id: schema.businesses.id }).from(schema.businesses).where(eq(schema.businesses.id, businessId)).for("update");
  if (!row) throw notFound();
}

async function requestCounts(db: DbOrTx, businessId: string, serviceIds: string[]): Promise<Map<string, number>> {
  if (!serviceIds.length) return new Map();
  const rows = await db
    .select({ serviceId: schema.leads.serviceId, n: count() })
    .from(schema.leads)
    .where(and(eq(schema.leads.businessId, businessId), isNotNull(schema.leads.serviceId), inArray(schema.leads.serviceId, serviceIds)))
    .groupBy(schema.leads.serviceId);
  return new Map(rows.map((r) => [r.serviceId ?? "", Number(r.n)]));
}

function toDto(row: Service, requestCount: number): PriceBookService {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    unit: row.unit,
    unitLabel: row.unitLabel,
    priceLowCents: row.priceLowCents,
    priceHighCents: row.priceHighCents,
    minChargeCents: row.minChargeCents,
    defaultQty: row.defaultQty,
    durationHint: row.durationHint,
    urgent: row.urgent,
    bookingMode: row.bookingMode,
    questions: row.questions,
    active: row.active,
    sort: row.sort,
    requestCount,
    version: row.updatedAt.toISOString(),
  };
}

function fieldsOf(row: Service): ServiceFields {
  const { name, description, unit, unitLabel, priceLowCents, priceHighCents, minChargeCents, defaultQty, durationHint, urgent, bookingMode, questions } = row;
  return { name, description, unit, unitLabel, priceLowCents, priceHighCents, minChargeCents, defaultQty, durationHint, urgent, bookingMode, questions };
}

async function rowsOf(db: DbOrTx, businessId: string): Promise<Service[]> {
  return db.select().from(schema.services).where(eq(schema.services.businessId, businessId)).orderBy(asc(schema.services.sort), asc(schema.services.name));
}

async function withCounts(db: DbOrTx, businessId: string, rows: Service[]): Promise<PriceBookService[]> {
  const counts = await requestCounts(db, businessId, rows.map((r) => r.id));
  return rows.map((row) => toDto(row, counts.get(row.id) ?? 0));
}

/** Every service of the business, switched off ones included, in the order customers see them. */
export async function listPriceBook(businessId: string): Promise<PriceBookService[]> {
  const db = await getDb();
  return withCounts(db, businessId, await rowsOf(db, businessId));
}

async function ownRow(db: DbOrTx, businessId: string, id: string): Promise<Service> {
  const [row] = await db
    .select()
    .from(schema.services)
    .where(and(eq(schema.services.id, id), eq(schema.services.businessId, businessId)));
  if (!row) throw notFound("That service is no longer in your price book.");
  return row;
}

/** The service row, locked until the transaction ends so a concurrent save waits instead of merging into a stale copy. */
async function lockOwnRow(tx: Tx, businessId: string, id: string): Promise<Service> {
  const [row] = await tx
    .select()
    .from(schema.services)
    .where(and(eq(schema.services.id, id), eq(schema.services.businessId, businessId)))
    .for("update");
  if (!row) throw notFound("That service is no longer in your price book.");
  return row;
}

export async function getPriceBookService(businessId: string, id: string): Promise<PriceBookService> {
  const db = await getDb();
  const row = await ownRow(db, businessId, id);
  const counts = await requestCounts(db, businessId, [row.id]);
  return toDto(row, counts.get(row.id) ?? 0);
}

async function nextSort(tx: Tx, businessId: string): Promise<number> {
  const [row] = await tx.select({ top: max(schema.services.sort) }).from(schema.services).where(eq(schema.services.businessId, businessId));
  return row?.top === null || row?.top === undefined ? 0 : row.top + 1;
}

async function takenKeys(tx: Tx, businessId: string): Promise<Set<string>> {
  const rows = await tx.select({ key: schema.services.key }).from(schema.services).where(eq(schema.services.businessId, businessId));
  return new Set(rows.map((r) => r.key));
}

async function assertRoom(tx: Tx, businessId: string, adding: number): Promise<void> {
  const [row] = await tx.select({ n: count() }).from(schema.services).where(eq(schema.services.businessId, businessId));
  if (Number(row?.n ?? 0) + adding > MAX_SERVICES) {
    throw badRequest(`A price book holds up to ${MAX_SERVICES} services. Delete or combine some before adding more.`);
  }
}

/** A new service from the contractor's own fields. Its key comes from the name and never changes. */
export async function createService(businessId: string, fields: ServiceFields): Promise<PriceBookService> {
  const db = await getDb();
  const row = await db.transaction(async (tx) => {
    await lockBusiness(tx, businessId);
    await assertRoom(tx, businessId, 1);
    const key = slugKeyFrom(fields.name, await takenKeys(tx, businessId), "service");
    const [inserted] = await tx
      .insert(schema.services)
      .values({ id: newId("svc"), businessId, key, ...fields, active: true, sort: await nextSort(tx, businessId) })
      .returning();
    return inserted;
  });
  return toDto(row, 0);
}

/**
 * A copy placed right after the original. It starts switched off, so the
 * quote form never shows two identical services while the copy is edited.
 */
export async function copyService(businessId: string, id: string): Promise<PriceBookService> {
  const db = await getDb();
  const row = await db.transaction(async (tx) => {
    await lockBusiness(tx, businessId);
    const source = await ownRow(tx, businessId, id);
    await assertRoom(tx, businessId, 1);
    const name = `${source.name} (copy)`.slice(0, 60);
    const key = slugKeyFrom(name, await takenKeys(tx, businessId), "service");
    const rows = await rowsOf(tx, businessId);
    const at = rows.findIndex((r) => r.id === source.id) + 1;
    const ordered = [...rows.slice(0, at), null, ...rows.slice(at)];
    for (const [sort, existing] of ordered.entries()) {
      if (existing && existing.sort !== sort) await tx.update(schema.services).set({ sort }).where(eq(schema.services.id, existing.id));
    }
    const [inserted] = await tx
      .insert(schema.services)
      .values({ id: newId("svc"), businessId, key, ...fieldsOf(source), name, active: false, sort: at })
      .returning();
    return inserted;
  });
  return toDto(row, 0);
}

/** Services from a trade list. Keys already in the price book are skipped, never overwritten. */
export async function addFromTrade(businessId: string, tradeId: string, keys: string[]): Promise<{ added: PriceBookService[]; skipped: string[] }> {
  if (!isKnownTrade(tradeId)) throw badRequest("Choose a trade from the list.", { tradeId: "Choose a trade from the list." });
  const pack = getPack(tradeId);
  const wanted = pack.services.filter((s) => keys.includes(s.key));
  const unknown = keys.filter((k) => !pack.services.some((s) => s.key === k));
  if (unknown.length) throw badRequest("Some of those services are not on this trade's list.", { keys: "Pick services from the list." });
  const db = await getDb();
  return db.transaction(async (tx) => {
    await lockBusiness(tx, businessId);
    const taken = await takenKeys(tx, businessId);
    const fresh = wanted.filter((s) => !taken.has(s.key));
    await assertRoom(tx, businessId, fresh.length);
    let sort = await nextSort(tx, businessId);
    const rows = fresh.map((s) => ({ id: newId("svc"), businessId, ...packServiceValues(s, sort++), active: true }));
    const added = rows.length ? await tx.insert(schema.services).values(rows).returning() : [];
    return { added: added.map((r) => toDto(r, 0)), skipped: wanted.filter((s) => taken.has(s.key)).map((s) => s.key) };
  });
}

/** Changes some fields of a service. The merged result must pass every rule a new service must. */
export async function updateService(businessId: string, id: string, patch: ServicePatch): Promise<PriceBookService> {
  const db = await getDb();
  const row = await db.transaction(async (tx) => {
    const current = await lockOwnRow(tx, businessId, id);
    const { active, ifVersion, ...changes } = patch;
    if (ifVersion !== undefined && ifVersion !== current.updatedAt.toISOString()) {
      throw conflict("This service was changed in another window. Reload the page to see the latest version, then make your change again.");
    }
    const fields = Object.keys(changes).length ? parseServiceFields({ ...fieldsOf(current), ...changes }) : null;
    const [updated] = await tx
      .update(schema.services)
      .set({ ...(fields ?? {}), ...(active === undefined ? {} : { active }), updatedAt: new Date() })
      .where(and(eq(schema.services.id, id), eq(schema.services.businessId, businessId)))
      .returning();
    return updated;
  });
  const counts = await requestCounts(db, businessId, [row.id]);
  return toDto(row, counts.get(row.id) ?? 0);
}

/** Saves several low / high prices (and on / off switches) at once: all of them or none. */
export async function updatePrices(businessId: string, updates: PriceUpdate[]): Promise<PriceBookService[]> {
  const ids = updates.map((u) => u.id);
  if (new Set(ids).size !== ids.length) throw badRequest("Each service can appear once.");
  const fields: Record<string, string> = {};
  updates.forEach((u, i) => {
    if (u.priceHighCents < u.priceLowCents) fields[`updates.${i}.priceHighCents`] = "The high price must be at least the low price.";
  });
  if (Object.keys(fields).length) throw badRequest("Please check the highlighted prices.", fields);
  const db = await getDb();
  await db.transaction(async (tx) => {
    const owned = ids.length
      ? await tx
          .select({ id: schema.services.id })
          .from(schema.services)
          .where(and(eq(schema.services.businessId, businessId), inArray(schema.services.id, ids)))
      : [];
    if (owned.length !== ids.length) throw notFound("One of those services is no longer in your price book. Reload the page and try again.");
    for (const u of updates) {
      await tx
        .update(schema.services)
        .set({ priceLowCents: u.priceLowCents, priceHighCents: u.priceHighCents, ...(u.active === undefined ? {} : { active: u.active }), updatedAt: new Date() })
        .where(and(eq(schema.services.id, u.id), eq(schema.services.businessId, businessId)));
    }
  });
  return listPriceBook(businessId);
}

export type RemoveOutcome = { outcome: "deleted" } | { outcome: "switched_off"; requestCount: number; service: PriceBookService };

/**
 * Deletes a service, unless quote requests refer to it: those keep their link
 * so their history stays readable, and the service is switched off instead.
 */
export async function removeService(businessId: string, id: string): Promise<RemoveOutcome> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await lockBusiness(tx, businessId);
    const row = await ownRow(tx, businessId, id);
    const requests = (await requestCounts(tx, businessId, [row.id])).get(row.id) ?? 0;
    if (requests > 0) {
      const [updated] = await tx.update(schema.services).set({ active: false, updatedAt: new Date() }).where(eq(schema.services.id, row.id)).returning();
      return { outcome: "switched_off", requestCount: requests, service: toDto(updated, requests) };
    }
    await tx.delete(schema.services).where(and(eq(schema.services.id, row.id), eq(schema.services.businessId, businessId)));
    return { outcome: "deleted" };
  });
}

/** Puts the services in the given order. The list must name every service of the business exactly once. */
export async function reorderServices(businessId: string, ids: string[]): Promise<PriceBookService[]> {
  const db = await getDb();
  await db.transaction(async (tx) => {
    await lockBusiness(tx, businessId);
    const rows = await rowsOf(tx, businessId);
    const known = new Set(rows.map((r) => r.id));
    if (ids.length !== rows.length || new Set(ids).size !== ids.length || ids.some((id) => !known.has(id))) {
      throw conflict("Your price book changed in another window. Reload the page and try again.");
    }
    for (const [sort, id] of ids.entries()) {
      await tx.update(schema.services).set({ sort }).where(and(eq(schema.services.id, id), eq(schema.services.businessId, businessId)));
    }
  });
  return listPriceBook(businessId);
}

export type ResetResult = {
  services: PriceBookService[];
  /** Services kept because quote requests refer to them, now switched off. */
  keptOff: number;
};

/**
 * Replaces the price book with the standard list for the business's trade.
 * Services that quote requests refer to keep their row (and id) so those
 * requests stay linked: one that is on the standard list is overwritten with
 * the standard values, any other is switched off and moved to the end.
 */
export async function resetPriceBook(business: Pick<Business, "id" | "tradeId">): Promise<ResetResult> {
  const pack = getPack(business.tradeId);
  const db = await getDb();
  const keptOff = await db.transaction(async (tx) => {
    await lockBusiness(tx, business.id);
    const rows = await rowsOf(tx, business.id);
    const counts = await requestCounts(tx, business.id, rows.map((r) => r.id));
    const referenced = rows.filter((r) => (counts.get(r.id) ?? 0) > 0);
    const keep = new Set(referenced.map((r) => r.id));
    const removable = rows.filter((r) => !keep.has(r.id)).map((r) => r.id);
    if (removable.length) await tx.delete(schema.services).where(and(eq(schema.services.businessId, business.id), inArray(schema.services.id, removable)));

    const byKey = new Map(referenced.map((r) => [r.key, r]));
    const fresh = [];
    for (const [sort, packService] of pack.services.entries()) {
      const values = { ...packServiceValues(packService, sort), active: true, updatedAt: new Date() };
      const existing = byKey.get(packService.key);
      if (existing) {
        await tx.update(schema.services).set(values).where(eq(schema.services.id, existing.id));
        byKey.delete(packService.key);
      } else {
        fresh.push({ id: newId("svc"), businessId: business.id, ...values });
      }
    }
    if (fresh.length) await tx.insert(schema.services).values(fresh);
    let sort = pack.services.length;
    for (const extra of byKey.values()) {
      await tx.update(schema.services).set({ active: false, sort: sort++, updatedAt: new Date() }).where(eq(schema.services.id, extra.id));
    }
    return byKey.size;
  });
  return { services: await listPriceBook(business.id), keptOff };
}

/**
 * The trade lists a contractor can add services from: their own trade first,
 * then every other trade alphabetically, with the general list last.
 */
export function tradeCatalog(ownTradeId: string): TradeCatalogEntry[] {
  const packs = listPacks();
  const own = getPack(ownTradeId);
  const ordered = [own, ...packs.filter((p) => p.id !== own.id)];
  return ordered.map((pack) => ({
    id: pack.id,
    name: pack.name,
    services: pack.services.map((s) => ({
      key: s.key,
      name: s.name,
      description: s.description,
      unitLabel: s.unitLabel,
      priceLowCents: dollarsToCents(s.priceLow),
      priceHighCents: dollarsToCents(s.priceHigh),
    })),
  }));
}
