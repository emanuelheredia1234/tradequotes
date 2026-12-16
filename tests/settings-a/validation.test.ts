import { describe, expect, it } from "vitest";
import { HttpError } from "@/server/http/errors";
import { embedSnippet, normalizeWebsite, parseSection } from "@/server/settings/profile";
import type { BusinessSectionData, SectionData } from "@/lib/dto/settings";

const LONG = "x".repeat(10_000);
const SCRIPT = '<script>alert("x")</script>';

function goodBusiness(over: Partial<BusinessSectionData> = {}): BusinessSectionData {
  return {
    name: "Cedar & Stone Remodeling",
    phone: "614-555-0142",
    email: "Office@CedarStone.example",
    websiteUrl: "cedarstone.example",
    addressLine: "2150 Maple Grove Rd",
    city: "Columbus",
    region: "oh",
    postalCode: "43215",
    timezone: "America/New_York",
    tradeId: "kitchen-bath-remodeling",
    ownerName: "Sam",
    yearsInBusiness: 12,
    licenseNumber: "",
    licensed: true,
    insured: true,
    serviceAreas: ["Columbus", "Dublin", "columbus"],
    about: "Family-run remodeling company.\r\n\r\n\r\n\r\nWe do kitchens.",
    usps: ["Family owned"],
    badges: ["Free Estimates", "Licensed & Insured"],
    freeEstimates: true,
    emergencyService: false,
    ...over,
  };
}

/** Field messages of a rejected section, keyed by path inside the section. */
function rejected(section: keyof SectionData, data: unknown): Record<string, string> {
  try {
    parseSection(section, data);
  } catch (err) {
    expect(err).toBeInstanceOf(HttpError);
    const http = err as HttpError;
    expect(http.status).toBe(400);
    return http.fields ?? {};
  }
  throw new Error(`Expected the ${section} section to be rejected.`);
}

describe("business section", () => {
  it("accepts good input and normalises it", () => {
    const data = parseSection("business", goodBusiness());
    expect(data.phone).toBe("(614) 555-0142");
    expect(data.email).toBe("office@cedarstone.example");
    expect(data.websiteUrl).toBe("https://cedarstone.example/");
    expect(data.region).toBe("OH");
    expect(data.serviceAreas).toEqual(["Columbus", "Dublin"]);
    expect(data.about).toBe("Family-run remodeling company.\n\nWe do kitchens.");
    expect(data.licenseNumber).toBeNull();
  });

  it("stores empty optional fields as null", () => {
    const data = parseSection("business", goodBusiness({ phone: " ", websiteUrl: "", addressLine: "", city: "", region: "", postalCode: "" }));
    expect(data).toMatchObject({ phone: null, websiteUrl: null, addressLine: null, city: null, region: null, postalCode: null });
  });

  it("refuses markup, 10,000-character strings and control characters that would hide text", () => {
    const fields = rejected("business", goodBusiness({ name: SCRIPT, about: LONG, ownerName: "<img src=x onerror=alert(1)>", city: LONG }));
    expect(fields.name).toMatch(/plain text/);
    expect(fields.about).toMatch(/1200 characters or fewer/);
    expect(fields.ownerName).toMatch(/plain text/);
    expect(fields.city).toMatch(/80 characters or fewer/);
    expect(parseSection("business", goodBusiness({ name: "Cedar\u0000 & Stone‮" })).name).toBe("Cedar & Stone");
  });

  it("refuses non-web addresses for the website", () => {
    for (const websiteUrl of ["javascript:alert(1)", "JaVaScRiPt:alert(document.cookie)", "data:text/html,hi", "ftp://example.com", "http://user:pw@example.com", "not a site", "localhost"]) {
      expect(rejected("business", goodBusiness({ websiteUrl })).websiteUrl, websiteUrl).toMatch(/website address/);
    }
    expect(normalizeWebsite("http://example.com/about#team")).toBe("http://example.com/about");
    expect(normalizeWebsite("example.com:8080")).toBe("https://example.com:8080/");
  });

  it("checks phone, email, state, ZIP, time zone and trade", () => {
    const fields = rejected("business", goodBusiness({ phone: "12", email: "nope", region: "XX", postalCode: "4321", timezone: "Mars/Olympus", tradeId: "astronaut" }));
    expect(Object.keys(fields).sort()).toEqual(["email", "phone", "postalCode", "region", "timezone", "tradeId"]);
    expect(parseSection("business", goodBusiness({ postalCode: "43215-1234", timezone: "America/Phoenix" })).postalCode).toBe("43215-1234");
  });

  it("only allows badges the switches confirm", () => {
    const fields = rejected("business", goodBusiness({ freeEstimates: false, insured: false, badges: ["Free Estimates", "Licensed & Insured", "Locally Owned", "24/7 emergency service"] }));
    expect(fields["badges.0"]).toMatch(/free/);
    expect(fields["badges.1"]).toMatch(/Insured/);
    expect(fields["badges.2"]).toBeUndefined();
    expect(fields["badges.3"]).toMatch(/emergency/);
  });

  it("needs the licensed switch for a licence number", () => {
    expect(rejected("business", goodBusiness({ licensed: false, badges: [], licenseNumber: "OH-12345" })).licensed).toMatch(/Licensed/);
    expect(rejected("business", goodBusiness({ licenseNumber: "12345; drop table" })).licenseNumber).toMatch(/letters, numbers/);
  });

  it("caps list lengths and refuses unknown or missing keys", () => {
    const fields = rejected("business", goodBusiness({ serviceAreas: Array.from({ length: 31 }, (_, i) => `Town ${i}`), usps: Array(7).fill("Proof"), badges: Array.from({ length: 9 }, (_, i) => `Badge ${i}`) }));
    expect(fields).toMatchObject({ serviceAreas: expect.any(String), usps: expect.any(String), badges: expect.any(String) });
    expect(rejected("business", { ...goodBusiness(), isAdmin: true })._).toBeDefined();
    const withoutName = Object.fromEntries(Object.entries(goodBusiness()).filter(([key]) => key !== "name"));
    expect(rejected("business", withoutName).name).toBeDefined();
    expect(rejected("business", "business")._).toBeDefined();
  });

  it("checks years in business", () => {
    expect(rejected("business", goodBusiness({ yearsInBusiness: -1 })).yearsInBusiness).toBeDefined();
    expect(rejected("business", goodBusiness({ yearsInBusiness: 2.5 })).yearsInBusiness).toBeDefined();
    expect(parseSection("business", goodBusiness({ yearsInBusiness: null })).yearsInBusiness).toBeNull();
  });
});

describe("brand section", () => {
  const good = { colors: { primary: "#1F3A4D", accent: "#e73", ink: "#0d1620", paper: "#f6f2ea" }, fontPair: "classic", tagline: "Kitchens and baths, done right", tone: "warm, plain-spoken" };

  it("normalises colours", () => {
    expect(parseSection("brand", good).colors).toEqual({ primary: "#1f3a4d", accent: "#ee7733", ink: "#0d1620", paper: "#f6f2ea" });
  });

  it("refuses invalid colours, unknown fonts and markup", () => {
    const fields = rejected("brand", { ...good, colors: { ...good.colors, primary: "red", accent: "#12345g", ink: "url(javascript:alert(1))" }, fontPair: "comic", tagline: SCRIPT, tone: LONG });
    expect(Object.keys(fields).sort()).toEqual(["colors.accent", "colors.ink", "colors.primary", "fontPair", "tagline", "tone"]);
  });

  it("refuses a missing colour and extra keys", () => {
    const three = Object.fromEntries(Object.entries(good.colors).filter(([key]) => key !== "paper"));
    expect(rejected("brand", { ...good, colors: three })["colors.paper"]).toBeDefined();
    expect(rejected("brand", { ...good, logoAssetId: "ast_x" })._).toBeDefined();
  });
});

describe("reviews section", () => {
  const review = { author: "Karen M.", text: "Sam and his crew redid our kitchen in three weeks.", rating: 5, source: "google" };

  it("accepts reviews and an overall rating", () => {
    const data = parseSection("reviews", { reviews: [review], rating: { value: 4.86, count: 87, source: "google" } });
    expect(data.reviews).toEqual([review]);
    expect(data.rating).toEqual({ value: 4.9, count: 87, source: "google" });
    expect(parseSection("reviews", { reviews: [], rating: null }).rating).toBeNull();
  });

  it("keeps the review word for word, apart from surrounding space", () => {
    const words = "  Great work.\nWould hire again.  ";
    expect(parseSection("reviews", { reviews: [{ ...review, text: words }], rating: null }).reviews[0].text).toBe("Great work.\nWould hire again.");
  });

  it("refuses bad stars, sources, markup and too many reviews", () => {
    const fields = rejected("reviews", {
      reviews: [
        { ...review, rating: 6 },
        { ...review, rating: 0, source: "made-up" },
        { ...review, text: SCRIPT, author: "" },
        { ...review, text: LONG },
      ],
      rating: { value: 5.5, count: 0, source: "google" },
    });
    expect(Object.keys(fields).sort()).toEqual(["rating.count", "rating.value", "reviews.0.rating", "reviews.1.rating", "reviews.1.source", "reviews.2.author", "reviews.2.text", "reviews.3.text"]);
    expect(rejected("reviews", { reviews: Array(31).fill(review), rating: null }).reviews).toMatch(/30/);
  });
});

describe("offers section", () => {
  const offer = { title: "10% off cabinet refacing", details: "Booked by March 31.", expires: "2027-03-31" };

  it("accepts offers with and without an end date", () => {
    const data = parseSection("offers", { offers: [offer, { ...offer, expires: "" }, { ...offer, expires: null }] });
    expect(data.offers.map((o) => o.expires)).toEqual(["2027-03-31", null, null]);
  });

  it("refuses invalid dates, empty titles, markup and more than ten offers", () => {
    const fields = rejected("offers", { offers: [{ ...offer, expires: "2027-02-30" }, { ...offer, title: " " }, { ...offer, details: SCRIPT }, { ...offer, expires: "tomorrow" }] });
    expect(Object.keys(fields).sort()).toEqual(["offers.0.expires", "offers.1.title", "offers.2.details", "offers.3.expires"]);
    expect(rejected("offers", { offers: Array(11).fill(offer) }).offers).toMatch(/10/);
  });
});

describe("form section", () => {
  const good = { headline: "", subhead: "", requirePhone: true, showGallery: true, showReviews: false, thankYou: "Thanks. Sam will look over your request today." };

  it("accepts the quote form options", () => {
    expect(parseSection("form", good)).toEqual(good);
  });

  it("refuses markup, long text and options it does not offer", () => {
    const fields = rejected("form", { ...good, headline: SCRIPT, subhead: LONG, thankYou: LONG });
    expect(Object.keys(fields).sort()).toEqual(["headline", "subhead", "thankYou"]);
    expect(rejected("form", { ...good, requireAddress: true })._).toBeDefined();
    expect(rejected("form", { ...good, requirePhone: "yes" }).requirePhone).toBeDefined();
  });
});

describe("notifications section", () => {
  it("accepts up to five addresses, lower-cased and without repeats", () => {
    const data = parseSection("notifications", { emails: ["Office@Example.com", "office@example.com", "crew@example.com"], newLead: true, newBooking: false });
    expect(data).toEqual({ emails: ["office@example.com", "crew@example.com"], newLead: true, newBooking: false });
  });

  it("refuses invalid addresses, header injection and more than five people", () => {
    const fields = rejected("notifications", { emails: ["not-an-email", "a@example.com\r\nBcc: x@example.com", SCRIPT], newLead: true, newBooking: true });
    expect(Object.keys(fields).sort()).toEqual(["emails.0", "emails.1", "emails.2"]);
    expect(rejected("notifications", { emails: ["a@x.com", "b@x.com", "c@x.com", "d@x.com", "e@x.com", "f@x.com"], newLead: true, newBooking: true }).emails).toMatch(/5/);
  });
});

describe("embed snippet", () => {
  it("points at the embedded quote page and only trusts height messages from this site's iframe", () => {
    const snippet = embedSnippet({ slug: "cedar-and-stone-remodeling", name: 'Cedar & "Stone" <b>' });
    expect(snippet).toContain('src="http://localhost:5000/q/cedar-and-stone-remodeling?embed=1"');
    expect(snippet).toContain('title="Request an estimate from Cedar &amp; &quot;Stone&quot; &lt;b&gt;"');
    expect(snippet).toContain('event.origin !== "http://localhost:5000"');
    expect(snippet).toContain("event.source !== frame.contentWindow");
    expect(snippet).toContain('data.type === "tradequotes:height"');
  });
});
