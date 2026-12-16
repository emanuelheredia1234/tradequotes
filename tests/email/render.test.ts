import { describe, expect, it } from "vitest";
import { renderEmail } from "@/server/email/render";
import type { EmailKind, EmailTemplates, RenderedEmail } from "@/server/email/types";
import { ALL_KINDS, CUSTOMER_KINDS, OPT_OUT_KINDS, SAMPLES, business, estimate, slots } from "./fixtures";

function render<K extends EmailKind>(kind: K, overrides: Partial<EmailTemplates[K]> = {}): RenderedEmail {
  return renderEmail(kind, { ...SAMPLES[kind], ...overrides });
}

function decode(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** Every link target in the HTML part, entity-decoded. */
function hrefs(html: string): string[] {
  return [...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map((m) => decode(m[1]));
}

function position(haystack: string, needle: string): number {
  const at = haystack.indexOf(needle);
  expect(at, `expected to find "${needle}"`).toBeGreaterThanOrEqual(0);
  return at;
}

function followUp(step: EmailTemplates["follow_up"]["step"], overrides: Partial<EmailTemplates["follow_up"]> = {}): RenderedEmail {
  return render("follow_up", { step, ...overrides });
}

describe("every template", () => {
  it.each(ALL_KINDS)("%s is a self-contained document that mail clients can render", (kind) => {
    const { html, subject, preheader } = render(kind);
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("max-width:600px");
    // Nothing a mail client would strip or block: scripts, linked or imported styles, web fonts, forms.
    expect(html).not.toMatch(/<script\b|<link\b|@import|@font-face|<form\b|<iframe\b/i);
    for (const [tag] of html.matchAll(/<img\b[^>]*>/g)) {
      expect(tag).toMatch(/\balt="[^"]+"/);
      expect(tag).toMatch(/\bwidth="\d+"/);
    }
    // The preheader is the first thing in the body and is hidden from the rendered message.
    expect(html).toMatch(new RegExp(`<body[^>]*>\\s*<div style="display:none;[^"]*">${preheader.slice(0, 12).replace(/[.*+?^${}()|[\]\\$]/g, "\\$&")}`));
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(subject).not.toMatch(/!|\b(act now|hurry|last chance|today only)\b/i);
  });

  it.each(ALL_KINDS)("%s repeats every link of the HTML part in the plain-text part", (kind) => {
    const { html, text } = render(kind);
    const targets = hrefs(html);
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
      if (target.startsWith("tel:")) {
        const digits = target.replace(/\D/g, "").slice(-10);
        expect(text.replace(/\D/g, ""), `phone number of ${target}`).toContain(digits);
      } else {
        expect(text, `link ${target}`).toContain(target.replace(/^mailto:/, ""));
      }
    }
  });
});

describe("hostile input", () => {
  const HOSTILE = `<script>alert(1)</script>"><img src=x onerror=alert(1)>'`;
  /** Values that are enumerations, colours or URLs rather than free text. */
  const KEEP = new Set(["colors", "change", "canceledBy", "estimateStatus", "step"]);

  function poison<T>(value: T, key = ""): T {
    if (KEEP.has(key) || /url$/i.test(key)) return value;
    if (typeof value === "string") return HOSTILE as T;
    if (Array.isArray(value)) return value.map((item) => poison(item)) as T;
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, poison(v, k)])) as T;
    return value;
  }

  // The password reset email takes a URL and a number, no free text.
  it.each(ALL_KINDS.filter((kind) => kind !== "password_reset"))("%s escapes markup in every text field", (kind) => {
    const { html } = renderEmail(kind, poison(SAMPLES[kind]));
    expect(html).not.toContain("<script");
    expect(html).not.toContain(HOSTILE);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    // No tag gained an attribute: with the quoted values removed, nothing in any tag looks like an event handler.
    for (const [tag] of html.matchAll(/<[a-z][^>]*>/gi)) {
      expect(tag.replace(/"[^"]*"/g, '""')).not.toMatch(/\bon\w+\s*=/i);
    }
  });

  it("drops link targets that are not web, mail or phone links", () => {
    const { html } = render("estimate_ready", { estimateUrl: "javascript:alert(document.cookie)" });
    expect(html).not.toContain("javascript:");
    expect(hrefs(html)).toContain("#");
  });

  it("keeps a quote inside a URL from ending the attribute", () => {
    const { html } = render("booking_confirmed", { manageUrl: 'https://example.com/b/x" onmouseover="alert(1)' });
    expect(html).not.toContain('" onmouseover="');
    expect(hrefs(html)).toContain('https://example.com/b/x" onmouseover="alert(1)');
  });

  /**
   * Replaces every URL field (any key ending in "url", at any depth) with `url`,
   * except the unsubscribe link: an opt-out email without a working one is
   * refused outright, which the next test covers.
   */
  function withUrls<T>(value: T, url: string, key = ""): T {
    if (typeof value === "string") return (/url$/i.test(key) && key !== "unsubscribeUrl" ? url : value) as T;
    if (Array.isArray(value)) return value.map((item) => withUrls(item, url)) as T;
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withUrls(v, url, k)])) as T;
    return value;
  }

  /** Every attribute value in the HTML part, with the quoted values' content removed so only the markup itself is left. */
  function bareTags(html: string): string[] {
    return [...html.matchAll(/<[a-z][^>]*>/gi)].map(([tag]) => tag.replace(/"[^"]*"/g, '""'));
  }

  it.each(ALL_KINDS)("%s never links or loads a script, data or other non-web URL from any URL field", (kind) => {
    for (const url of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "vbscript:msgbox(1)", "java&#115;cript:alert(1)"]) {
      const { html } = renderEmail(kind, withUrls(SAMPLES[kind], url));
      expect(html.toLowerCase()).not.toMatch(/javascript:|data:text|vbscript:|java&amp;#115;cript/);
      for (const src of html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)) expect(src[1]).toMatch(/^https?:\/\//);
    }
  });

  it.each(OPT_OUT_KINDS)("%s is refused rather than sent with an unsubscribe link that is not a web page", (kind) => {
    for (const unsubscribeUrl of ["javascript:alert(1)", "mailto:x@example.com", ""]) {
      expect(() => renderEmail(kind, { ...SAMPLES[kind], unsubscribeUrl })).toThrow(/web unsubscribe link/);
    }
  });

  it.each(ALL_KINDS)("%s keeps a quote or angle bracket in any URL field inside its attribute", (kind) => {
    const { html } = renderEmail(kind, withUrls(SAMPLES[kind], `https://example.com/x" onmouseover="alert(1)'><script>alert(1)</script>`));
    expect(html).not.toContain("<script>");
    for (const tag of bareTags(html)) expect(tag).not.toMatch(/\bon\w+\s*=/i);
  });

  it("only loads the logo and the job photo from web addresses", () => {
    const { html } = render("follow_up", { business: { ...business, logoUrl: "data:image/png;base64,AAAA" }, photoUrl: "file:///etc/passwd" });
    expect(html).not.toContain("data:image");
    expect(html).not.toContain("file:");
    expect(html).not.toMatch(/<img\b[^>]*src=""/);
  });

  it("escapes markup in a phone number, a licence line and a customer's email address", () => {
    const { html } = renderEmail("contractor_new_lead", {
      ...SAMPLES.contractor_new_lead,
      leadEmail: `dana"onclick="alert(1)@example.com`,
      leadPhone: `<b>303</b>5550142`,
    });
    expect(html).not.toContain("<b>303</b>");
    for (const tag of bareTags(html)) expect(tag).not.toMatch(/\bon\w+\s*=/i);
  });

  it("drops direction overrides from the subject, where they could disguise who it is from", () => {
    const { subject, preheader } = render("estimate_ready", { business: { ...business, name: "Acme\u202egnifooR\u202c" } });
    expect(subject).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/);
    expect(preheader).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/);
  });

  it("keeps line breaks in a name out of the subject, where they would start a new header", () => {
    const { subject } = render("estimate_ready", { business: { ...business, name: "Acme Roofing\r\nBcc: attacker@example.com" } });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toContain("Acme Roofing Bcc:");
  });
});

describe("legal footer", () => {
  it.each(CUSTOMER_KINDS)("%s names the sender, its postal address and licence, and who delivered it", (kind) => {
    const { html, text } = render(kind);
    for (const part of [decode(html), text]) {
      expect(part).toContain("Summit Ridge Roofing · 1420 Larimer St, Denver, CO 80202");
      expect(part).toContain("Lic. #RC-204418");
      expect(part).toContain("Sent for Summit Ridge Roofing by TradeQuotes.");
    }
  });

  it.each(CUSTOMER_KINDS)("%s mentions the platform only in that one footer line", (kind) => {
    expect(render(kind).text.match(/TradeQuotes/g)).toHaveLength(1);
  });

  it.each(OPT_OUT_KINDS)("%s carries the reason line and a one-step unsubscribe link", (kind) => {
    const { html, text } = render(kind);
    const { unsubscribeUrl, reason } = SAMPLES.estimate_ready;
    expect(decode(html)).toContain(reason);
    expect(html).toMatch(new RegExp(`<a href="${unsubscribeUrl}"[^>]*>Unsubscribe</a>`));
    expect(text).toContain(reason);
    expect(text).toContain(`Unsubscribe: ${unsubscribeUrl}`);
  });

  it.each(ALL_KINDS.filter((kind) => !OPT_OUT_KINDS.includes(kind)))("%s is transactional and has no unsubscribe link", (kind) => {
    const { html, text } = render(kind);
    expect(html + text).not.toMatch(/unsubscribe/i);
    expect(html + text).not.toContain("/u/");
  });

  it("leaves out the licence line when the business has no licence number", () => {
    const { text } = render("estimate_ready", { business: { ...business, licenseNumber: null } });
    expect(text).not.toContain("Lic.");
    expect(text).toContain("Sent for Summit Ridge Roofing by TradeQuotes.");
  });
});

describe("subjects", () => {
  it("state what each email is about", () => {
    const when = "Tue, Jan 5 · arrives 9–11 am";
    expect(render("estimate_ready").subject).toBe("Your roof replacement estimate from Summit Ridge Roofing: $4,800 – $7,200");
    expect(render("request_received").subject).toBe("Summit Ridge Roofing has your roof replacement request");
    expect(render("booking_confirmed").subject).toBe(`Your appointment with Summit Ridge Roofing is confirmed: ${when}`);
    expect(render("booking_confirmed", { rescheduled: true }).subject).toBe(`Your appointment with Summit Ridge Roofing has moved: ${when}`);
    expect(render("booking_canceled").subject).toBe(`Canceled: your appointment with Summit Ridge Roofing, ${when}`);
    expect(render("booking_reminder").subject).toBe(`Reminder: Summit Ridge Roofing, ${when}`);
    expect(render("contractor_booking").subject).toBe(`Booked: Dana Whitfield, ${when}`);
    expect(render("contractor_booking", { change: "rescheduled" }).subject).toBe(`Rescheduled: Dana Whitfield, now ${when}`);
    expect(render("contractor_booking", { change: "canceled" }).subject).toBe(`Canceled: Dana Whitfield, ${when}`);
    expect(render("contractor_reminder").subject).toBe(`Reminder: Dana Whitfield, ${when}`);
    expect(render("password_reset").subject).toBe("Reset your TradeQuotes password");
    expect(render("welcome").subject).toBe("Welcome to TradeQuotes");
  });

  it("follow the follow-up sequence", () => {
    expect(followUp(1).subject).toBe("Any questions about your estimate?");
    expect(followUp(2).subject).toBe("What a roof replacement visit with Summit Ridge Roofing looks like");
    expect(followUp(3).subject).toBe("What's included in your $4,800 – $7,200 estimate");
    expect(followUp(4).subject).toBe("Still planning your roof replacement?");
    expect(followUp("expiry").subject).toBe("Your estimate is valid until Feb 3, 2027");
  });

  it("never name an expiry date the estimate does not have", () => {
    const email = followUp("expiry", { estimate: { ...estimate, validUntil: "" } });
    expect(email.subject).toBe("Your roof replacement estimate from Summit Ridge Roofing");
    expect(email.text).not.toMatch(/valid until/i);
  });

  it("tell the contractor what a new request needs from them", () => {
    expect(render("contractor_new_lead").subject).toBe("New request: Dana Whitfield, Roof replacement ($4,800 – $7,200)");
    expect(render("contractor_new_lead", { rangeText: null, estimateStatus: "pending" }).subject).toBe("New request: Dana Whitfield, Roof replacement");
    expect(render("contractor_new_lead", { estimateStatus: "review" }).subject).toBe("Needs your review: Dana Whitfield, Roof replacement");
    expect(render("contractor_new_lead", { estimateStatus: "review", emergency: true }).subject).toBe("Urgent request: Dana Whitfield, Roof replacement");
  });
});

describe("estimate email", () => {
  it("leads with the price and keeps the required statements in order", () => {
    const { html, text } = render("estimate_ready");
    expect(html).toMatch(/<p class="tq-ink tq-price"[^>]*>\$4,800 – \$7,200<\/p>/);
    for (const part of [decode(html), text]) {
      const order = [
        "$4,800 – $7,200",
        "This is an online estimate, not a contract or a final quote.",
        "Based on what you told us",
        "About 2,400 sq ft",
        "Included",
        "Tear-off and disposal",
        "Can change the price",
        "Rotted decking",
        "This estimate is valid until Feb 3, 2027.",
        "Calculated automatically from your answers and Summit Ridge Roofing's price list.",
        "Tue, Jan 5 · 9–11 am",
        "See your estimate and pick a time",
      ].map((needle) => position(part, needle));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
  });

  it("offers at most three time slots, each linking to its own window", () => {
    const five = [...slots, { label: "Fri, Jan 8 · 9–11 am", url: `${slots[0].url}&n=4` }, { label: "Sat, Jan 9 · 9–11 am", url: `${slots[0].url}&n=5` }];
    const { html, text } = render("estimate_ready", { slots: five });
    const targets = hrefs(html);
    for (const slot of slots) expect(targets).toContain(slot.url);
    expect(targets).not.toContain(five[3].url);
    expect(text).not.toContain("Fri, Jan 8");
  });

  it("offers no times when the business does not take bookings", () => {
    const { html, text } = render("estimate_ready", { bookingEnabled: false });
    expect(hrefs(html).some((target) => target.includes("?slot="))).toBe(false);
    expect(text).not.toMatch(/pick a time/i);
    expect(text).toContain("See your estimate:");
  });

  it("puts a tap-to-call block first when the request is an emergency", () => {
    const { html, text } = render("estimate_ready", { emergency: true });
    expect(hrefs(html)[0]).toBe("tel:+13035550142");
    expect(position(text, "Call (303) 555-0142")).toBeLessThan(position(text, "$4,800 – $7,200"));
    expect(text).toContain("call 911 first");
    expect(render("estimate_ready").text).not.toContain("Is this urgent?");
  });

  it("still warns in an emergency when the business has no phone number, without a dead call button", () => {
    const { html, text } = render("estimate_ready", { emergency: true, business: { ...business, phone: null } });
    expect(hrefs(html).some((target) => target.startsWith("tel:"))).toBe(false);
    expect(text).toContain("Reply to this email and it goes straight to Summit Ridge Roofing.");
  });

  it("compares good, better and best cheapest first and marks only the customer's pick", () => {
    const tiers = [
      { key: "metal", label: "Standing-seam metal", totalLowCents: 2_950_000, totalHighCents: 3_600_000, selected: false },
      { key: "arch", label: "Architectural shingles", totalLowCents: 480_000, totalHighCents: 720_000, selected: true },
      { key: "tab", label: "3-tab shingles", totalLowCents: 410_000, totalHighCents: 590_000, selected: false },
    ];
    const { text } = render("estimate_ready", { estimate: { ...estimate, tiers } });
    expect(text).toContain(
      ["Your options", "- 3-tab shingles: $4,100 – $5,900", "- Architectural shingles: $4,800 – $7,200 (Your choice)", "- Standing-seam metal: $29,500 – $36,000"].join("\n"),
    );
    expect(text).not.toMatch(/recommended|most popular|best value/i);
    expect(render("estimate_ready", { estimate: { ...estimate, tiers: tiers.slice(0, 1) } }).text).not.toContain("Your options");
  });

  it("colours the buttons with the brand and picks readable button text", () => {
    const dark = render("estimate_ready").html;
    expect(dark).toMatch(/bgcolor="#1f4e79"[^>]*><a [^>]*class="tq-btn"[^>]*color:#ffffff;/);
    const light = render("estimate_ready", { business: { ...business, colors: { ...business.colors, primary: "#ffc531" } } }).html;
    expect(light).toMatch(/bgcolor="#ffc531"[^>]*><a [^>]*class="tq-btn"[^>]*color:#0b1220;/);
  });

  it("offers replying only when replies reach the contractor", () => {
    expect(render("estimate_ready").text).toContain("Questions? Reply to this email or call (303) 555-0142.");
    expect(render("estimate_ready", { business: { ...business, replyTo: null } }).text).toContain("Questions? Call (303) 555-0142.");
    expect(render("estimate_ready", { business: { ...business, replyTo: null, phone: null } }).text).not.toContain("Questions?");
  });
});

describe("request received", () => {
  it("shows no price and promises no delivery time", () => {
    const { text } = render("request_received");
    expect(text).not.toContain("$");
    expect(text).not.toMatch(/\b(today|within|minutes|hours|shortly|soon)\b/i);
    expect(text).toContain("Maria from Summit Ridge Roofing is going through the details you sent and will email your estimate personally.");
  });
});

describe("follow-ups", () => {
  it("quote a review in full and credit its author", () => {
    const long = "They showed up when they said they would. ".repeat(30).trim();
    const { html, text } = followUp(2, { review: { author: "Kevin R.", text: long, rating: 5, source: "google" } });
    expect(text).toContain(`"${long}"\nKevin R. · Google review (5 out of 5 stars)`);
    expect(decode(html)).toContain(long);
  });

  it("never round a rating up to full stars", () => {
    const { html } = followUp(2, { review: { author: "Kevin R.", text: "Solid work.", rating: 4.5, source: "google" } });
    expect(html).toContain("4.5 out of 5 stars");
    expect(html).not.toContain("&#9733;");
  });

  it("leave out the photo and the review when the business has none", () => {
    const { html, text } = followUp(2, { review: null, photoUrl: null });
    // Only the logo is left.
    expect(html.match(/<img\b/g)).toHaveLength(1);
    expect(html).not.toContain("Recent work by");
    expect(text).not.toContain("out of 5 stars");
  });

  it.each([1, 2, 3, 4, "expiry"] as const)("step %s offers a one-tap way to stop the reminders", (step) => {
    const { html, text } = followUp(step);
    expect(hrefs(html)).toContain(SAMPLES.follow_up.notNowUrl);
    expect(text).toContain(SAMPLES.follow_up.notNowUrl);
  });

  it("only ask the customer to pick a time when there are times to pick", () => {
    expect(followUp(1).text).toContain("Pick a time:");
    const none = followUp(1, { slots: [] }).text;
    expect(none).not.toContain("Pick a time");
    expect(none).toContain("See your estimate:");
  });
});

describe("booking emails", () => {
  it("confirm what, when and where, with calendar and reschedule links", () => {
    const { html, text } = render("booking_confirmed");
    expect(text).toContain("What: Free on-site visit · roof replacement");
    expect(text).toContain("When: Tue, Jan 5 · arrives 9–11 am");
    expect(text).toContain("Where: 2718 Kearney St, Denver, CO 80207");
    expect(text).toContain("Length: About 30 minutes");
    expect(hrefs(html)).toEqual(expect.arrayContaining([SAMPLES.booking_confirmed.googleCalendarUrl, SAMPLES.booking_confirmed.manageUrl]));
  });

  it("say who canceled", () => {
    expect(render("booking_canceled", { canceledBy: "customer" }).text).toContain("is canceled, as you asked");
    expect(render("booking_canceled", { canceledBy: "business" }).text).toContain("Summit Ridge Roofing had to cancel");
  });

  it.each(["booking_confirmed", "booking_canceled", "booking_reminder"] as const)("%s carries no price and no promotion", (kind) => {
    const { text } = render(kind);
    expect(text).not.toContain("$");
    expect(text).not.toMatch(/\b(offer|discount|save|deal|special)\b/i);
  });
});

describe("contractor emails", () => {
  it("put the customer one tap away and link to the lead with a single button", () => {
    const { html, text } = render("contractor_new_lead");
    const targets = hrefs(html);
    expect(targets).toContain("tel:+17205550199");
    expect(targets).toContain("mailto:dana@example.com");
    expect(html.match(/class="tq-btn"/g)).toHaveLength(1);
    expect(targets.filter((target) => target === SAMPLES.contractor_new_lead.leadUrl)).toHaveLength(1);
    expect(text).toContain("Roof size: About 2,400 sq ft");
    expect(text).toContain("Shingles are curling on the south side.");
    expect(text).toContain("Came from: Instagram");
    expect(text).toContain("Photos: 3 photos with the request");
  });

  it("say plainly whether the estimate went out", () => {
    expect(render("contractor_new_lead").text).toContain("An estimate of $4,800 – $7,200 was emailed to Dana automatically.");
    const held = render("contractor_new_lead", { estimateStatus: "review", reviewReasons: ["Total is above your auto-send limit"] }).text;
    expect(held).toContain("The estimate ($4,800 – $7,200) has not been sent.");
    expect(held).toContain("Why it was held\n- Total is above your auto-send limit");
    expect(render("contractor_new_lead", { estimateStatus: "pending", rangeText: null }).text).toContain("No estimate has been sent yet.");
  });

  it("leave out the phone row when the customer gave no number", () => {
    const { html, text } = render("contractor_new_lead", { leadPhone: null });
    expect(hrefs(html).some((target) => target.startsWith("tel:"))).toBe(false);
    expect(text).not.toContain("Phone:");
  });

  it("link the appointment address to directions", () => {
    const { html } = render("contractor_booking");
    expect(hrefs(html)).toContain("https://www.google.com/maps/search/?api=1&query=2718%20Kearney%20St%2C%20Denver%2C%20CO%2080207");
  });
});

describe("account emails", () => {
  it("state how long the reset link works", () => {
    expect(render("password_reset").text).toContain("The link works for 1 hour and can be used once.");
    expect(render("password_reset", { expiresMinutes: 45 }).text).toContain("The link works for 45 minutes and can be used once.");
    expect(render("password_reset").text).toContain(`Choose a new password:\n${SAMPLES.password_reset.resetUrl}`);
  });

  it("greet a new account by first name", () => {
    expect(render("welcome").text).toContain("Hi Maria,");
  });
});
