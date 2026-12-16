/**
 * Fills a development database with one realistic demo business so every
 * screen has something to show: work photos, a price book, quote requests in
 * every stage, estimates, booked visits and (optionally) rendered ads.
 *
 *   npm run seed:demo -- [--photos <dir>] [--ads] [--fresh] [--email you@example.com] [--password <pw>] [--force]
 *
 * Requests go through the same code path as the public quote form, so the
 * script doubles as a smoke test of the estimate pipeline.
 */
import "./_env";
import fs from "node:fs";
import path from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import sharp from "sharp";
import type { LeadSubmission } from "@/lib/api";
import { newId, newLinkCode } from "@/lib/ids";
import type { LeadSource, LeadTiming } from "@/lib/types";
import { registerUser } from "@/server/auth/accounts";
import { bookSlot, openSlots } from "@/server/booking/service";
import { activeServices, createBusiness, getBusiness, updateBusiness } from "@/server/businesses/service";
import { consentText } from "@/server/businesses/public";
import { createCampaign } from "@/server/campaigns/generate";
import { closeDb, dbDriver, getDb, schema } from "@/server/db/client";
import type { Business, Lead, Service, User } from "@/server/db/schema";
import { emailConfig, isProduction } from "@/server/env";
import { drainJobs } from "@/server/jobs/queue";
import { createLead } from "@/server/leads/intake";
import { estimateView } from "@/server/leads/view";
import { analyzePhotosJob } from "@/server/media/analyze";
import { deleteAsset, listAssets, saveImageAsset } from "@/server/media/assets";
import { isKnownTrade } from "@/server/trades";

const args = process.argv.slice(2);
const has = (name: string) => args.includes("--" + name);
const value = (name: string) => {
  const i = args.indexOf("--" + name);
  return i >= 0 ? (args[i + 1] ?? null) : null;
};

const EMAIL = (value("email") ?? "demo@tradequotes.test").toLowerCase();
const PASSWORD = value("password") ?? "cedar-stone-demo";
const DAY_MS = 86_400_000;

/** Royalty-free interior photos (Unsplash licence), fetched when no --photos folder is given. */
const REMOTE_PHOTOS = [
  ["kitchen-island.jpg", "photo-1556911220-bff31c812dba"],
  ["kitchen-white.jpg", "photo-1556909212-d5b604d0c90d"],
  ["kitchen-pendants.jpg", "photo-1484154218962-a197022b5858"],
  ["bath-shower.jpg", "photo-1584622650111-993a426fbf0a"],
  ["bath-tub.jpg", "photo-1620626011761-996317b8d101"],
  ["bath-dark.jpg", "photo-1600566752355-35792bedcfea"],
  ["bath-white.jpg", "photo-1552321554-5fefe8c9ef14"],
  ["living-room.jpg", "photo-1600210492486-724fe5c67fb0"],
] as const;

interface Persona {
  name: string;
  email: string;
  phone?: string;
  zip: string;
  timing: LeadTiming;
  description: string;
  daysAgo: number;
  /** What happens after the estimate goes out. */
  outcome: "sent" | "viewed" | "booked" | "won" | "lost" | "custom";
  platform: "facebook" | "instagram" | "google_business" | null;
  wonValue?: number;
}

const PERSONAS: Persona[] = [
  { name: "Grace Okafor", email: "grace.okafor@example.com", phone: "(614) 555-0181", zip: "43215", timing: "asap", description: "We just bought the house and the kitchen is original from the 80s. Cabinets are in rough shape.", daysAgo: 0, outcome: "sent", platform: "facebook" },
  { name: "Maria Alvarez", email: "maria.alvarez@example.com", phone: "(614) 555-0114", zip: "43201", timing: "asap", description: "Looking to redo the hall bathroom before family visits next month.", daysAgo: 0, outcome: "booked", platform: "instagram" },
  { name: "James O'Connor", email: "james.oconnor@example.com", zip: "43221", timing: "two_weeks", description: "Tub to walk-in shower conversion for my mother. Needs a low threshold.", daysAgo: 1, outcome: "viewed", platform: "google_business" },
  { name: "Deshawn Carter", email: "deshawn.carter@example.com", phone: "(614) 555-0127", zip: "43085", timing: "flexible", description: "Want to finish about half of our basement as a family room with a small wet bar. Roughly 500 square feet.", daysAgo: 1, outcome: "custom", platform: "facebook" },
  { name: "Priya Natarajan", email: "priya.natarajan@example.com", zip: "43017", timing: "flexible", description: "Replacing laminate counters. Kitchen is L-shaped with a small island.", daysAgo: 2, outcome: "sent", platform: null },
  { name: "Emily Chen", email: "emily.chen@example.com", phone: "(614) 555-0162", zip: "43212", timing: "two_weeks", description: "Primary bath refresh: new vanity, tile floor and lighting.", daysAgo: 3, outcome: "booked", platform: "facebook" },
  { name: "Ahmed Hassan", email: "ahmed.hassan@example.com", phone: "(614) 555-0139", zip: "43026", timing: "researching", description: "Getting an idea of cost before we decide between refacing and new cabinets.", daysAgo: 5, outcome: "viewed", platform: "instagram" },
  { name: "Robert Kowalski", email: "robert.kowalski@example.com", phone: "(614) 555-0175", zip: "43209", timing: "asap", description: "Water damage under the sink ruined the cabinet base and part of the floor.", daysAgo: 9, outcome: "won", platform: "google_business", wonValue: 6400 },
  { name: "Sarah Thompson", email: "sarah.thompson@example.com", zip: "43235", timing: "flexible", description: "Small powder room update.", daysAgo: 12, outcome: "lost", platform: "facebook" },
  { name: "Linda Park", email: "linda.park@example.com", phone: "(614) 555-0108", zip: "43214", timing: "two_weeks", description: "Backsplash and under-cabinet lighting. Counters are staying.", daysAgo: 14, outcome: "sent", platform: null },
  { name: "Tom Becker", email: "tom.becker@example.com", phone: "(614) 555-0193", zip: "43202", timing: "two_weeks", description: "Full gut of a 5x8 bathroom in a 1950s ranch.", daysAgo: 20, outcome: "won", platform: "instagram", wonValue: 14850 },
  { name: "Daniel Rivera", email: "daniel.rivera@example.com", zip: "43230", timing: "researching", description: "Thinking about opening the wall between the kitchen and dining room.", daysAgo: 26, outcome: "viewed", platform: "facebook" },
];

/** Small deterministic generator so every run produces the same demo data. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function findOrCreateUser(): Promise<User> {
  const db = await getDb();
  const [existing] = await db.select().from(schema.users).where(eq(schema.users.email, EMAIL));
  return existing ?? registerUser({ name: "Sam Whitaker", email: EMAIL, password: PASSWORD });
}

async function removeBusiness(business: Business): Promise<void> {
  const db = await getDb();
  const assets = await db.select().from(schema.assets).where(eq(schema.assets.businessId, business.id));
  for (const asset of assets) await deleteAsset(asset).catch(() => undefined);
  await db.delete(schema.jobs).where(eq(schema.jobs.businessId, business.id));
  await db.delete(schema.emails).where(eq(schema.emails.businessId, business.id));
  await db.delete(schema.events).where(eq(schema.events.businessId, business.id));
  await db.delete(schema.businesses).where(eq(schema.businesses.id, business.id));
}

async function setUpBusiness(user: User): Promise<Business> {
  const tradeId = isKnownTrade("kitchen-bath-remodeling") ? "kitchen-bath-remodeling" : "general";
  const created = await createBusiness(user, { name: "Cedar & Stone Remodeling", websiteUrl: null, tradeId, timezone: "America/New_York" });
  return updateBusiness(created.id, {
    phone: "(614) 555-0142",
    email: EMAIL,
    addressLine: "2150 Maple Grove Rd",
    city: "Columbus",
    region: "OH",
    postalCode: "43215",
    brand: { colors: { primary: "#1f3a4d", accent: "#e8703a", ink: "#0d1620", paper: "#f6f2ea" }, fontPair: "bold", tone: "friendly, straightforward, local", tagline: "Kitchens and baths, done right" },
    profile: {
      ...created.profile,
      about: "Cedar & Stone is a family-run remodeling company serving Columbus and the surrounding suburbs. We handle kitchens and bathrooms from design through the final walkthrough with our own crew.",
      usps: ["Family owned", "Our own crew on every job", "Clear written estimates"],
      yearsInBusiness: 12,
      licensed: true,
      insured: true,
      serviceAreas: ["Columbus", "Dublin", "Westerville", "Upper Arlington", "Hilliard"],
      badges: ["Free Estimates", "Licensed & Insured", "Locally Owned"],
      freeEstimates: true,
      ownerName: "Sam",
      rating: { value: 4.9, count: 87, source: "google" },
      reviews: [
        { author: "Karen M.", rating: 5, source: "google", text: "Sam and his crew redid our kitchen in three weeks. They showed up when they said they would and kept the house clean every day." },
        { author: "Luis R.", rating: 5, source: "google", text: "The estimate matched the final price and the tile work in our shower is beautiful. Would hire them again without hesitation." },
        { author: "Beth A.", rating: 5, source: "facebook", text: "Great communication from the first visit to the last. Our bathroom finally feels like it belongs in this decade." },
      ],
    },
    onboarding: { completed: ["website", "photos", "brand", "pricing"], dismissed: false, websiteAnalysis: null },
  });
}

async function loadPhotos(dir: string | null): Promise<{ name: string; data: Buffer }[]> {
  if (dir) {
    const files = fs.readdirSync(dir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).sort();
    if (!files.length) fail(`No .jpg, .png or .webp files in ${dir}`);
    return files.slice(0, 16).map((f) => ({ name: f, data: fs.readFileSync(path.join(dir, f)) }));
  }
  const out: { name: string; data: Buffer }[] = [];
  for (const [name, id] of REMOTE_PHOTOS) {
    try {
      const res = await fetch(`https://images.unsplash.com/${id}?auto=format&fit=crop&w=1800&q=80`, { signal: AbortSignal.timeout(20_000) });
      if (res.ok) out.push({ name, data: Buffer.from(await res.arrayBuffer()) });
    } catch {
      // Offline or blocked: fall through to generated placeholders.
    }
  }
  if (out.length >= 3) return out;
  console.log("Could not download sample photos; using plain placeholders instead. Pass --photos <dir> for real ones.");
  const colors = ["#8fa3ad", "#c2b59b", "#7d8f7a", "#b08f7c", "#9aa6b8", "#a7a08f"];
  return Promise.all(
    colors.map(async (color, i) => ({
      name: `placeholder-${i + 1}.jpg`,
      data: await sharp({ create: { width: 1600, height: 1200, channels: 3, background: color } })
        .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><text x="800" y="620" font-family="sans-serif" font-size="72" fill="white" text-anchor="middle">Sample photo ${i + 1}</text></svg>`) }])
        .jpeg({ quality: 82 })
        .toBuffer(),
    })),
  );
}

/** Answers a service's questions the way a customer plausibly would, varying by request. */
function answersFor(service: Service, pick: number): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  service.questions.forEach((q, i) => {
    if (q.type === "select" && q.options.length) out[q.key] = q.options[(pick + i) % q.options.length].value;
    else if (q.type === "number") {
      const min = q.min ?? 1;
      const max = q.max ?? Math.max(min * 10, 100);
      out[q.key] = Math.round(min + ((max - min) * (((pick + i) % 4) + 1)) / 8);
    } else if (q.type === "boolean") out[q.key] = (pick + i) % 3 === 0;
    else if (q.type === "text" && q.required) out[q.key] = "Standard";
  });
  return out;
}

async function waitForEstimates(businessId: string): Promise<void> {
  const db = await getDb();
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    await drainJobs({ maxMs: 20_000, types: ["lead.estimate", "email.send"] });
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.leads)
      .where(and(eq(schema.leads.businessId, businessId), eq(schema.leads.status, "estimating")));
    if (!row?.n) return;
    // Another process (a running dev server) may hold the jobs; give it a moment.
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  console.warn("Some estimates were still being prepared after two minutes.");
}

async function backdate(lead: Lead, days: number): Promise<void> {
  if (days <= 0) return;
  const db = await getDb();
  const shift = sql.raw(`interval '${Math.floor(days)} days'`);
  await db.execute(sql`update leads set created_at = created_at - ${shift}, updated_at = updated_at - ${shift} where id = ${lead.id}`);
  await db.execute(sql`update estimates set created_at = created_at - ${shift}, updated_at = updated_at - ${shift}, sent_at = sent_at - ${shift}, valid_until = valid_until - ${shift} where lead_id = ${lead.id}`);
  await db.execute(sql`update emails set created_at = created_at - ${shift}, sent_at = sent_at - ${shift} where lead_id = ${lead.id}`);
  await db.execute(sql`update events set created_at = created_at - ${shift} where lead_id = ${lead.id}`);
}

async function seedTraffic(business: Business): Promise<Record<string, string>> {
  const db = await getDb();
  const codes: Record<string, string> = {};
  for (const platform of ["facebook", "instagram", "google_business"]) {
    const code = newLinkCode();
    await db.insert(schema.links).values({ code, businessId: business.id, platform, label: "bio" });
    codes[platform] = code;
  }
  const random = prng(20260101);
  const rows: (typeof schema.events.$inferInsert)[] = [];
  const platforms = Object.keys(codes);
  for (let i = 0; i < 260; i++) {
    const platform = platforms[Math.floor(random() * platforms.length)];
    const createdAt = new Date(Date.now() - random() * 30 * DAY_MS);
    const visitorId = `demo${String(i).padStart(4, "0")}visitor`;
    rows.push({ businessId: business.id, type: "link_click", linkCode: codes[platform], visitorId, meta: { platform }, createdAt });
    if (random() < 0.62) rows.push({ businessId: business.id, type: "form_view", linkCode: codes[platform], visitorId, meta: {}, createdAt: new Date(createdAt.getTime() + 4000) });
    if (random() < 0.24) rows.push({ businessId: business.id, type: "form_start", linkCode: codes[platform], visitorId, meta: {}, createdAt: new Date(createdAt.getTime() + 30_000) });
  }
  await db.insert(schema.events).values(rows);
  await db.execute(sql`update links set clicks = (select count(*) from events where events.link_code = links.code and events.type = 'link_click') where business_id = ${business.id}`);
  return codes;
}

async function seedLeads(business: Business, codes: Record<string, string>): Promise<void> {
  const db = await getDb();
  const services = await activeServices(business.id);
  if (!services.length) fail("The demo business has no services to quote.");
  const created: { persona: Persona; lead: Lead }[] = [];

  for (const [i, persona] of PERSONAS.entries()) {
    const service = persona.outcome === "custom" ? null : services[i % services.length];
    const submission: LeadSubmission = {
      slug: business.slug,
      serviceKey: service?.key ?? null,
      customService: service ? undefined : "Basement finishing",
      answers: service ? answersFor(service, i) : {},
      description: persona.description,
      timing: persona.timing,
      postalCode: persona.zip,
      name: persona.name,
      email: persona.email,
      phone: persona.phone,
      photoIds: [],
      consentText: consentText(business),
      elapsedMs: 75_000,
    };
    // A distinct address per request keeps the form's per-IP limit out of the way.
    const { lead } = await createLead(business, submission, { ip: `198.51.100.${10 + i}`, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) seed" });
    if (!lead) fail("A demo request was rejected as automated; the seed data needs updating.");
    const source: LeadSource = persona.platform ? { platform: persona.platform, code: codes[persona.platform] ?? null, utmSource: persona.platform, utmMedium: "social", confidence: "modeled" } : {};
    await db.update(schema.leads).set({ source }).where(eq(schema.leads.id, lead.id));
    created.push({ persona, lead });
  }

  await waitForEstimates(business.id);
  for (const { persona, lead } of created) await backdate(lead, persona.daysAgo);

  const fresh = async (id: string) => (await db.select().from(schema.leads).where(eq(schema.leads.id, id)))[0];
  for (const { persona, lead } of created) {
    const current = await fresh(lead.id);
    if (["viewed", "booked", "won", "lost"].includes(persona.outcome)) await estimateView(current, business, { record: true });

    if (persona.outcome === "booked") {
      const slots = await openSlots(business);
      const slot = slots[Math.min(slots.length - 1, 2 + created.findIndex((c) => c.lead.id === lead.id) * 3)];
      if (slot) await bookSlot(await fresh(lead.id), { start: slot.start.toISOString(), address: `${120 + persona.daysAgo * 7} Linden Ave, Columbus, OH ${persona.zip}`, phone: persona.phone });
    }
    if (persona.outcome === "won") {
      const visit = new Date(Date.now() - Math.max(1, persona.daysAgo - 3) * DAY_MS);
      await db.insert(schema.bookings).values({
        id: newId("bkg"),
        businessId: business.id,
        leadId: lead.id,
        kind: "visit",
        status: "completed",
        startsAt: visit,
        endsAt: new Date(visit.getTime() + 2 * 3_600_000),
        timezone: business.timezone,
        address: `${300 + persona.daysAgo} Oakwood Dr, Columbus, OH ${persona.zip}`,
        phone: persona.phone ?? null,
        manageToken: newId("bkg") + newLinkCode(12),
      });
      await db
        .update(schema.leads)
        .set({ status: "won", wonValueCents: (persona.wonValue ?? 5000) * 100, followUpStoppedAt: new Date(), followUpStopReason: "won", firstActionAt: new Date(current.createdAt.getTime() + 14 * 60_000) })
        .where(eq(schema.leads.id, lead.id));
      await db.insert(schema.events).values({ businessId: business.id, type: "job_won", leadId: lead.id, linkCode: current.source.code ?? null, meta: {} });
    }
    if (persona.outcome === "lost") {
      await db
        .update(schema.leads)
        .set({ status: "lost", lostReason: "Went with another contractor", followUpStoppedAt: new Date(), followUpStopReason: "lost" })
        .where(eq(schema.leads.id, lead.id));
    }
  }
  // Booking confirmations and reminders queued above.
  await drainJobs({ maxMs: 20_000, types: ["email.send"] });
}

async function seedAds(business: Business): Promise<void> {
  const db = await getDb();
  const campaign = await createCampaign(business, { images: 6, videos: 1, name: "Spring kitchens and baths" });
  console.log("Rendering ads (this takes a minute or two)...");
  const deadline = Date.now() + 8 * 60_000;
  while (Date.now() < deadline) {
    await drainJobs({ maxMs: 60_000, types: ["campaign.generate", "creative.render"] });
    const [row] = await db.select({ status: schema.campaigns.status, error: schema.campaigns.error }).from(schema.campaigns).where(eq(schema.campaigns.id, campaign.id));
    if (row?.status === "ready") return;
    if (row?.status === "failed") return console.warn("Ad generation failed:", row.error);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  console.warn("Ads were still rendering after eight minutes; they will finish in the background when the app runs.");
}

async function main(): Promise<void> {
  if (isProduction() && !has("force")) fail("Refusing to add demo data to a production database. Pass --force if you really mean it.");
  if (emailConfig().driver !== "log" && !has("force")) fail("An email provider is configured, so seeding would send real emails. Unset it or pass --force.");

  await getDb();
  if ((await dbDriver()) === "embedded") console.log("Using the embedded database. Stop the dev server first: two processes must not open it at once.");

  const user = await findOrCreateUser();
  const db = await getDb();
  const [existing] = await db.select().from(schema.businesses).where(eq(schema.businesses.ownerUserId, user.id));
  if (existing && !has("fresh")) {
    console.log(`Demo data already exists (${existing.name}). Pass --fresh to rebuild it.`);
    return summary(existing);
  }
  if (existing) await removeBusiness(existing);

  let business = await setUpBusiness(user);
  console.log(`Created ${business.name} (/q/${business.slug})`);

  const photos = await loadPhotos(value("photos"));
  const ids: string[] = [];
  for (const photo of photos) {
    const asset = await saveImageAsset({ businessId: business.id, kind: "work_photo", visibility: "public", data: photo.data, originalName: photo.name });
    ids.push(asset.id);
  }
  await analyzePhotosJob(business.id, ids);
  console.log(`Added ${(await listAssets(business.id, ["work_photo"])).length} work photos`);

  const codes = await seedTraffic(business);
  await seedLeads(business, codes);
  const [counts] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.leads).where(eq(schema.leads.businessId, business.id));
  const stages = await db.select({ status: schema.leads.status, n: sql<number>`count(*)::int` }).from(schema.leads).where(eq(schema.leads.businessId, business.id)).groupBy(schema.leads.status);
  console.log(`Added ${counts?.n ?? 0} quote requests: ${stages.map((s) => `${s.n} ${s.status}`).join(", ")}`);

  if (has("ads")) await seedAds(business);
  business = (await getBusiness(business.id)) ?? business;
  // Leftover photo-analysis and follow-up jobs belong to the running app, not to this script.
  await db.delete(schema.jobs).where(and(eq(schema.jobs.businessId, business.id), inArray(schema.jobs.type, ["assets.analyze_photos"]), eq(schema.jobs.status, "queued")));
  summary(business);
}

function summary(business: Business): void {
  console.log("");
  console.log(`Sign in:     /login   ${EMAIL}  /  ${value("password") ? "(the password you passed)" : PASSWORD}`);
  console.log(`Quote page:  /q/${business.slug}`);
}

try {
  await main();
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await closeDb().catch(() => undefined);
}
