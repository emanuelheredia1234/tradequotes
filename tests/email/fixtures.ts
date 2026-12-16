import { defaultBrand, defaultOnboarding, defaultProfile, defaultSettings, defaultSocial } from "@/lib/defaults";
import { newId, newToken } from "@/lib/ids";
import { getDb, schema } from "@/server/db/client";
import type { Business, Lead } from "@/server/db/schema";
import { resetEnvCache } from "@/server/env";
import type { EmailBusiness, EmailKind, EmailSlot, EmailTemplates, EstimateContent, OutgoingEmail } from "@/server/email/types";

export const APP = "http://localhost:5000";

export const business: EmailBusiness = {
  name: "Summit Ridge Roofing",
  ownerName: "Maria",
  phone: "3035550142",
  replyTo: "maria@summitridge.example",
  postalAddress: "1420 Larimer St, Denver, CO 80202",
  licenseNumber: "Lic. #RC-204418",
  logoUrl: `${APP}/m/ast_logo/logo.png`,
  colors: { primary: "#1f4e79", accent: "#f5b83d", ink: "#0f1c2b" },
};

export const estimateUrl = `${APP}/e/tok_estimate`;

export const slots: EmailSlot[] = [
  { label: "Tue, Jan 5 · 9–11 am", url: `${estimateUrl}?slot=2027-01-05T16%3A00%3A00.000Z#book` },
  { label: "Wed, Jan 6 · 1–3 pm", url: `${estimateUrl}?slot=2027-01-06T20%3A00%3A00.000Z#book` },
  { label: "Thu, Jan 7 · 9–11 am", url: `${estimateUrl}?slot=2027-01-07T16%3A00%3A00.000Z#book` },
];

export const estimate: EstimateContent = {
  lowCents: 480_000,
  highCents: 720_000,
  summary: "Here is what replacing your roof would typically cost.",
  basedOn: [
    { key: "size", label: "Roof size", display: "About 2,400 sq ft", value: 2400 },
    { key: "stories", label: "Stories", display: "2", value: 2 },
  ],
  included: ["Tear-off and disposal", "New underlayment"],
  canChange: ["Rotted decking", "Permit fees"],
  timeline: "Two to three days once work starts.",
  validUntil: "Feb 3, 2027",
  tiers: [],
  disclaimer: "Assumes normal access for a dumpster.",
};

export const unsubscribe = {
  unsubscribeUrl: `${APP}/u/led_sample.signature`,
  reason: "You're receiving this because you asked Summit Ridge Roofing for an estimate on Jan 4, 2027.",
};

const customer = { business, customerFirstName: "Dana", serviceName: "roof replacement", estimateUrl };
const lead = { leadName: "Dana Whitfield", leadPhone: "7205550199", serviceName: "Roof replacement", leadUrl: `${APP}/app/leads/led_sample` };
const whenLabel = "Tue, Jan 5 · arrives 9–11 am";
const address = "2718 Kearney St, Denver, CO 80207";

/** One complete, valid input per template. */
export const SAMPLES: { [K in EmailKind]: EmailTemplates[K] } = {
  estimate_ready: { ...customer, ...unsubscribe, estimate, slots, emergency: false, bookingEnabled: true },
  request_received: { ...customer, ...unsubscribe, slots, emergency: false, bookingEnabled: true },
  follow_up: {
    ...customer,
    ...unsubscribe,
    step: 2,
    estimate,
    slots,
    review: { author: "Kevin R.", text: "They replaced our roof in two days and left the yard spotless.", rating: 5, source: "google" },
    photoUrl: `${APP}/m/ast_photo/roof.jpg`,
    notNowUrl: `${unsubscribe.unsubscribeUrl}?not_now=1`,
  },
  booking_confirmed: {
    ...customer,
    appointmentLabel: "Free on-site visit",
    whenLabel,
    address,
    visitMinutes: 30,
    manageUrl: `${APP}/b/tok_manage`,
    googleCalendarUrl: "https://calendar.google.com/calendar/render?action=TEMPLATE&text=Roof%20visit&dates=20270105T160000Z%2F20270105T180000Z",
    rescheduled: false,
  },
  booking_canceled: { ...customer, whenLabel, canceledBy: "business" },
  booking_reminder: { ...customer, hoursBefore: 24, whenLabel, address, manageUrl: `${APP}/b/tok_manage` },
  contractor_new_lead: {
    business,
    ...lead,
    leadEmail: "dana@example.com",
    timingLabel: "Within 2 weeks",
    location: "80207",
    answers: estimate.basedOn,
    description: "Shingles are curling on the south side.",
    photoCount: 3,
    rangeText: "$4,800 – $7,200",
    estimateStatus: "sent",
    reviewReasons: [],
    emergency: false,
    sourceLabel: "Instagram",
  },
  contractor_booking: {
    business,
    ...lead,
    change: "booked",
    appointmentLabel: "Free on-site visit",
    whenLabel,
    address,
    customerNote: "Gate code is 4471.",
    rangeText: "$4,800 – $7,200",
  },
  contractor_reminder: { business, ...lead, hoursBefore: 3, whenLabel, address },
  password_reset: { resetUrl: `${APP}/reset-password/tok_reset`, expiresMinutes: 60 },
  welcome: { name: "Maria Alvarez", dashboardUrl: `${APP}/app` },
};

export const ALL_KINDS = Object.keys(SAMPLES) as EmailKind[];
/** Emails a homeowner receives in the contractor's name. */
export const CUSTOMER_KINDS: EmailKind[] = ["estimate_ready", "request_received", "follow_up", "booking_confirmed", "booking_canceled", "booking_reminder"];
/** Customer emails that are not purely transactional and so must carry an opt-out. */
export const OPT_OUT_KINDS: EmailKind[] = ["estimate_ready", "request_received", "follow_up"];

// ───────────────────────────── Database ─────────────────────────────

export async function resetEmailTables(): Promise<void> {
  const db = await getDb();
  await db.delete(schema.jobs);
  await db.delete(schema.emails);
  await db.delete(schema.emailSuppressions);
  // Businesses and leads go with their owner.
  await db.delete(schema.users);
}

export async function seedBusiness(values: Partial<typeof schema.businesses.$inferInsert> = {}): Promise<Business> {
  const db = await getDb();
  const userId = newId("usr");
  await db.insert(schema.users).values({ id: userId, email: `${userId}@owner.example`, passwordHash: "x" });
  const [row] = await db
    .insert(schema.businesses)
    .values({
      id: newId("biz"),
      ownerUserId: userId,
      slug: `biz-${newToken(6).toLowerCase()}`,
      name: "Summit Ridge Roofing",
      brand: defaultBrand(),
      profile: defaultProfile(),
      settings: defaultSettings(),
      onboarding: defaultOnboarding(),
      social: defaultSocial(),
      calendarToken: newToken(),
      ...values,
    })
    .returning();
  return row;
}

export async function seedLead(businessId: string, email: string, values: Partial<typeof schema.leads.$inferInsert> = {}): Promise<Lead> {
  const db = await getDb();
  const [row] = await db
    .insert(schema.leads)
    .values({ id: newId("led"), businessId, publicToken: newToken(), name: "Dana Whitfield", email, serviceName: "Roof replacement", ...values })
    .returning();
  return row;
}

export const ONE_CLICK_HEADERS = { "List-Unsubscribe": `<${APP}/u/led_sample.signature>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };

export function outgoing(overrides: Partial<OutgoingEmail> = {}): OutgoingEmail {
  return {
    kind: "estimate_ready",
    to: "dana@example.com",
    fromName: "Summit Ridge Roofing",
    replyTo: "maria@summitridge.example",
    rendered: { subject: "Your estimate", preheader: "Preview", html: "<p>Hello</p>", text: "Hello" },
    // The default kind is an opt-out email, which is only accepted with its business and one-click unsubscribe headers.
    businessId: "biz_sample",
    headers: ONE_CLICK_HEADERS,
    ...overrides,
  };
}

/** Sets or clears environment variables and makes the app re-read them. */
export function setEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCache();
}
