/**
 * Writes every email template, filled with realistic sample data, to
 * .tmp/emails/<name>.html and .txt plus an index.html that links them all.
 *
 *   npx tsx --conditions=react-server scripts/preview-emails.ts
 *
 * Open .tmp/emails/index.html in a browser, or screenshot the files, to review
 * the design. Nothing is sent and no database is touched.
 */
import fs from "node:fs";
import path from "node:path";
import { renderEmail } from "../src/server/email/render";
import type { EmailBusiness, EmailSlot, EmailTemplates, EstimateContent, RenderedEmail } from "../src/server/email/types";

const OUT_DIR = path.join(process.cwd(), ".tmp", "emails");
const APP = "https://app.tradequotes.example";

/**
 * Sample images. Real emails only accept web addresses for images, so the
 * templates are given placeholder addresses and the written files point at
 * local copies instead; the preview then works offline.
 */
const IMAGES = [
  {
    url: `${APP}/m/ast_logo/logo.png`,
    file: "assets/logo.svg",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="96" viewBox="0 0 360 96"><path d="M8 52 48 16l40 36v36H8z" fill="#1f4e79"/><path d="M34 88V62h28v26z" fill="#f5b83d"/><text x="104" y="44" font-family="Arial,Helvetica,sans-serif" font-size="30" font-weight="700" fill="#1f4e79">SUMMIT RIDGE</text><text x="105" y="76" font-family="Arial,Helvetica,sans-serif" font-size="21" letter-spacing="5" fill="#44566b">ROOFING</text></svg>`,
  },
  {
    url: `${APP}/m/ast_photo/roof.jpg`,
    file: "assets/photo.svg",
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="1104" height="620" viewBox="0 0 1104 620"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8fbfe8"/><stop offset="1" stop-color="#dcebf7"/></linearGradient></defs><rect width="1104" height="620" fill="url(#s)"/><path d="M120 360 552 110l432 250v260H120z" fill="#46505c"/><path d="M190 380h724v240H190z" fill="#e9e2d3"/><path d="M470 440h164v180H470z" fill="#7a4b2a"/><path d="M0 590h1104v30H0z" fill="#5d8a4a"/></svg>`,
  },
] as const;
const [LOGO, PHOTO] = [IMAGES[0].url, IMAGES[1].url];

const business: EmailBusiness = {
  name: "Summit Ridge Roofing",
  ownerName: "Maria",
  phone: "3035550142",
  replyTo: "maria@summitridgeroofing.example",
  postalAddress: "1420 Larimer St, Denver, CO 80202",
  licenseNumber: "Lic. #RC-204418",
  logoUrl: LOGO,
  colors: { primary: "#1f4e79", accent: "#f5b83d", ink: "#0f1c2b" },
};

/** Same business with no logo, a light brand colour and no phone: the awkward case for buttons and contact lines. */
const plainBusiness: EmailBusiness = {
  ...business,
  name: "Brightside Plumbing & Drain",
  ownerName: "",
  phone: null,
  licenseNumber: null,
  logoUrl: null,
  postalAddress: "88 Canal Rd, Suite 4, Tampa, FL 33602",
  colors: { primary: "#ffc531", accent: "#0f766e", ink: "#111827" },
};

const estimateUrl = `${APP}/e/Jq3mV8rT2xLp9KdYw6ZsB1nC`;
const slots: EmailSlot[] = [
  { label: "Tomorrow · 9–11 am", url: `${estimateUrl}?slot=2027-01-05T16%3A00%3A00.000Z#book` },
  { label: "Wed, Jan 6 · 1–3 pm", url: `${estimateUrl}?slot=2027-01-06T20%3A00%3A00.000Z#book` },
  { label: "Thu, Jan 7 · 9–11 am", url: `${estimateUrl}?slot=2027-01-07T16%3A00%3A00.000Z#book` },
];

const estimate: EstimateContent = {
  lowCents: 1_480_000,
  highCents: 1_720_000,
  summary:
    "Thanks for the details. Based on a roof of about 2,400 sq ft with one layer to tear off, replacing it with architectural shingles would typically land in this range.",
  basedOn: [
    { key: "size", label: "Roof size", display: "About 2,400 sq ft", value: 2400 },
    { key: "stories", label: "Stories", display: "2", value: 2 },
    { key: "material", label: "Shingle type", display: "Architectural asphalt", value: "architectural" },
    { key: "layers", label: "Layers to remove", display: "1", value: 1 },
    { key: "leaks", label: "Active leaks", display: "No", value: false },
  ],
  included: ["Tear-off and disposal of the existing shingles", "Synthetic underlayment and new drip edge", "Architectural shingles, installed", "Clean-up with a magnetic nail sweep"],
  canChange: ["Rotted decking found under the old shingles", "Permit fees set by your city", "Skylight or chimney flashing that needs replacing"],
  timeline: "Most roofs of this size take 2 to 3 days once work starts.",
  validUntil: "Feb 3, 2027",
  tiers: [
    { key: "three_tab", label: "3-tab shingles", totalLowCents: 1_210_000, totalHighCents: 1_430_000, selected: false },
    { key: "architectural", label: "Architectural shingles", totalLowCents: 1_480_000, totalHighCents: 1_720_000, selected: true },
    { key: "metal", label: "Standing-seam metal", totalLowCents: 2_950_000, totalHighCents: 3_600_000, selected: false },
  ],
  disclaimer: "Prices assume standard roof pitch and normal access for a dumpster.",
};

const customer = { business, customerFirstName: "Dana", serviceName: "roof replacement", estimateUrl };
const unsubscribe = {
  unsubscribeUrl: `${APP}/u/led_8sKq2LmN4pRt6VwX0yZaBc.pX3m9Qk2vL7sT1wZ8yB4nC6dF0hJ5rA`,
  reason: "You're receiving this because you asked Summit Ridge Roofing for an estimate on Jan 4, 2027.",
};
const notNowUrl = `${unsubscribe.unsubscribeUrl}?not_now=1`;
const followUpBase = {
  ...customer,
  ...unsubscribe,
  estimate,
  slots,
  notNowUrl,
  photoUrl: PHOTO,
  review: {
    author: "Kevin R.",
    rating: 5,
    source: "google",
    text: "Maria's crew replaced our roof in two days and left the yard cleaner than they found it. The final price matched what we were told after the visit.",
  },
};

/**
 * The longest values the forms accept, to check that nothing overflows the
 * card on a phone: a long trading name, a long service, a long unbroken email
 * address and an owner name with an apostrophe and accents.
 */
const longBusiness: EmailBusiness = {
  ...business,
  name: "O'Sullivan & Daughters Kitchen, Bath and Whole-Home Remodeling Co.",
  ownerName: "Siobhán-Éléonore",
  logoUrl: null,
  licenseNumber: "CA Lic. #987654 · Bonded and insured under policy GL-2026-000184",
  postalAddress: "12500 Northwest Business Park Boulevard, Building C, Suite 1400, Rancho Santa Margarita, CA 92688",
  colors: { primary: "#0b0b0b", accent: "#ffffff", ink: "#000000" },
};
const longService = "whole-house repipe with PEX-A, drywall patching and texture matching";
const longCustomer = { ...customer, business: longBusiness, customerFirstName: "Maximilian-Alexander", serviceName: longService };
const longUnsubscribe = {
  ...unsubscribe,
  reason: `You're receiving this because you asked ${longBusiness.name} for an estimate on Jan 4, 2027.`,
};

const lead = { leadName: "Dana Whitfield", leadPhone: "7205550199", serviceName: "Roof replacement", leadUrl: `${APP}/app/leads/led_8sKq2LmN4pRt6VwX0yZaBc` };
const address = "2718 Kearney St, Denver, CO 80207";
const whenLabel = "Tue, Jan 5 · arrives 9–11 am";

/** One preview: the file name, and the rendered email. */
type Preview = [name: string, email: RenderedEmail];

function render<K extends keyof EmailTemplates>(name: string, kind: K, data: EmailTemplates[K]): Preview {
  return [name, renderEmail(kind, data)];
}

const previews: Preview[] = [
  render("estimate_ready", "estimate_ready", { ...customer, ...unsubscribe, estimate, slots, emergency: false, bookingEnabled: true }),
  render("estimate_ready.emergency", "estimate_ready", {
    ...customer,
    ...unsubscribe,
    serviceName: "roof leak repair",
    estimate: { ...estimate, lowCents: 45_000, highCents: 90_000, tiers: [], summary: "" },
    slots: slots.slice(0, 2),
    emergency: true,
    bookingEnabled: true,
  }),
  render("estimate_ready.plain", "estimate_ready", {
    ...customer,
    ...unsubscribe,
    business: plainBusiness,
    reason: "You're receiving this because you asked Brightside Plumbing & Drain for an estimate on Jan 4, 2027.",
    customerFirstName: "",
    serviceName: "water heater replacement",
    estimate: {
      ...estimate,
      lowCents: 185_000,
      highCents: 240_000,
      summary: "",
      basedOn: [
        { key: "fuel", label: "Fuel", display: "Natural gas", value: "gas" },
        { key: "size", label: "Tank size", display: "50 gallons", value: 50 },
      ],
      included: ["A new 50-gallon gas water heater, installed", "Removal and disposal of the old unit", "New supply lines and shut-off valve"],
      canChange: ["Venting or gas line that has to be brought up to code", "Permit fees set by your city"],
      tiers: [],
      timeline: "",
      disclaimer: "",
    },
    slots: [],
    emergency: false,
    bookingEnabled: false,
  }),
  render("estimate_ready.long", "estimate_ready", {
    ...longCustomer,
    ...longUnsubscribe,
    estimate: {
      ...estimate,
      lowCents: 12_480_000,
      highCents: 17_720_000,
      tiers: estimate.tiers.map((tier) => ({ ...tier, label: `${tier.label} with upgraded fittings and a 50-year manufacturer warranty` })),
    },
    slots: [],
    emergency: true,
    bookingEnabled: true,
  }),
  render("request_received", "request_received", { ...customer, ...unsubscribe, slots, emergency: false, bookingEnabled: true }),
  render("request_received.emergency-no-phone", "request_received", {
    ...customer,
    ...unsubscribe,
    business: plainBusiness,
    reason: "You're receiving this because you asked Brightside Plumbing & Drain for an estimate on Jan 4, 2027.",
    serviceName: "burst pipe repair",
    slots: [],
    emergency: true,
    bookingEnabled: true,
  }),
  render("follow_up.1", "follow_up", { ...followUpBase, step: 1 }),
  render("follow_up.2", "follow_up", { ...followUpBase, step: 2 }),
  render("follow_up.3", "follow_up", { ...followUpBase, step: 3 }),
  render("follow_up.4", "follow_up", { ...followUpBase, step: 4 }),
  render("follow_up.expiry", "follow_up", { ...followUpBase, step: "expiry" }),
  render("follow_up.2.long", "follow_up", { ...followUpBase, ...longCustomer, ...longUnsubscribe, step: 2, slots: [], photoUrl: null, review: null }),
  render("follow_up.4.plain", "follow_up", {
    ...followUpBase,
    business: plainBusiness,
    reason: "You're receiving this because you asked Brightside Plumbing & Drain for an estimate on Jan 4, 2027.",
    serviceName: "water heater replacement",
    step: 4,
    slots: [],
  }),
  render("booking_confirmed.long", "booking_confirmed", {
    ...longCustomer,
    appointmentLabel: "Free on-site visit",
    whenLabel,
    address: "12500 Northwest Business Park Boulevard, Unit 1400B, Rancho Santa Margarita, CA 92688",
    visitMinutes: 90,
    manageUrl: `${APP}/b/Hn5tR9wQ2zXc7VbK4mLs8PdF`,
    googleCalendarUrl: "https://calendar.google.com/calendar/render?action=TEMPLATE",
    rescheduled: true,
  }),
  render("booking_confirmed", "booking_confirmed", {
    ...customer,
    appointmentLabel: "Free on-site visit",
    whenLabel,
    address,
    visitMinutes: 30,
    manageUrl: `${APP}/b/Hn5tR9wQ2zXc7VbK4mLs8PdF`,
    googleCalendarUrl: "https://calendar.google.com/calendar/render?action=TEMPLATE&text=Summit%20Ridge%20Roofing%20visit&dates=20270105T160000Z%2F20270105T180000Z",
    rescheduled: false,
  }),
  render("booking_canceled", "booking_canceled", { ...customer, whenLabel, canceledBy: "business" }),
  render("booking_reminder", "booking_reminder", { ...customer, hoursBefore: 24, whenLabel, address, manageUrl: `${APP}/b/Hn5tR9wQ2zXc7VbK4mLs8PdF` }),
  render("contractor_new_lead", "contractor_new_lead", {
    business,
    ...lead,
    leadEmail: "dana.whitfield@example.com",
    timingLabel: "Within 2 weeks",
    location: "80207",
    answers: estimate.basedOn,
    description: "Shingles are curling on the south side and we found granules in the gutters. Roof is about 19 years old.\nBest to call after 4 pm.",
    photoCount: 3,
    rangeText: "$14,800 – $17,200",
    estimateStatus: "sent",
    reviewReasons: [],
    emergency: false,
    sourceLabel: "Instagram",
  }),
  render("contractor_new_lead.review", "contractor_new_lead", {
    business,
    ...lead,
    serviceName: "Roof leak repair",
    leadEmail: "dana.whitfield@example.com",
    timingLabel: "As soon as possible",
    location: "80207",
    answers: estimate.basedOn.slice(0, 3),
    description: "Water is coming through the ceiling in the upstairs hallway.",
    photoCount: 1,
    rangeText: "$450 – $900",
    estimateStatus: "review",
    reviewReasons: ["The request describes a possible emergency", "The customer's description mentions damage the price book does not cover"],
    emergency: true,
    sourceLabel: null,
  }),
  render("contractor_new_lead.long", "contractor_new_lead", {
    business: longBusiness,
    ...lead,
    leadName: "Maximilian-Alexander Featherstonehaugh-Montgomery",
    leadPhone: null,
    serviceName: longService,
    leadEmail: "maximilian.alexander.featherstonehaugh-montgomery@verylongcustomerdomain.example.com",
    timingLabel: "Within 2 weeks",
    location: "",
    answers: [{ key: "notes", label: "Which rooms have exposed pipes or access panels", display: "Basement utility room, under the kitchen sink and behind the upstairs linen closet", value: "x" }],
    description: "",
    photoCount: 0,
    rangeText: null,
    estimateStatus: "pending",
    reviewReasons: [],
    emergency: false,
    sourceLabel: null,
  }),
  render("contractor_booking", "contractor_booking", {
    business,
    ...lead,
    change: "booked",
    appointmentLabel: "Free on-site visit",
    whenLabel,
    address,
    customerNote: "Gate code is 4471. The dog is friendly.",
    rangeText: "$14,800 – $17,200",
  }),
  render("contractor_reminder", "contractor_reminder", { business, ...lead, hoursBefore: 3, whenLabel, address }),
  render("password_reset", "password_reset", { resetUrl: `${APP}/reset-password/Zk3vN8qR1xTm6LpY9wBs2CdF4hJ7gA5e`, expiresMinutes: 60 }),
  render("welcome", "welcome", { name: "Maria Alvarez", dashboardUrl: `${APP}/app` }),
];

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function indexPage(items: Preview[]): string {
  const rows = items
    .map(
      ([name, email]) =>
        `<tr><td><a href="${name}.html">${name}</a> · <a href="${name}.txt">text</a></td><td><strong>${escapeHtml(email.subject)}</strong><br><span>${escapeHtml(email.preheader)}</span></td></tr>`,
    )
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Email previews</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:32px;color:#1f2937}table{border-collapse:collapse}td{padding:10px 16px 10px 0;border-bottom:1px solid #e5e7eb;vertical-align:top}span{color:#6b7280}</style>
</head><body><h1>Email previews</h1><table>
${rows}
</table></body></html>`;
}

function withLocalImages(html: string): string {
  return IMAGES.reduce((out, image) => out.replaceAll(image.url, image.file), html);
}

fs.mkdirSync(path.join(OUT_DIR, "assets"), { recursive: true });
for (const image of IMAGES) fs.writeFileSync(path.join(OUT_DIR, image.file), image.svg);
for (const [name, email] of previews) {
  fs.writeFileSync(path.join(OUT_DIR, `${name}.html`), withLocalImages(email.html));
  fs.writeFileSync(path.join(OUT_DIR, `${name}.txt`), `Subject: ${email.subject}\nPreheader: ${email.preheader}\n\n${email.text}`);
}
fs.writeFileSync(path.join(OUT_DIR, "index.html"), indexPage(previews));
console.log(`Wrote ${previews.length} emails to ${path.relative(process.cwd(), OUT_DIR)}`);
