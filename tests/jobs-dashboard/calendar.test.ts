import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import type { CalendarLinks } from "@/lib/dto/bookings";
import { closeDb } from "@/server/db/client";
import { GET as feed } from "@/app/api/calendar/[token]/route";
import { POST as resetLink } from "@/app/api/app/bookings/calendar-link/route";
import { call, createTenant, seedBooking, seedLead, type Tenant } from "./helpers";

afterAll(closeDb);

const ORIGIN = "http://localhost:5000";
let acme: Tenant;
let rival: Tenant;

beforeAll(async () => {
  acme = await createTenant("Acme Remodeling");
  rival = await createTenant("Rival Remodeling");
  const day = 86_400_000;
  const mk = async (tenant: Tenant, name: string, offsetDays: number, status: "confirmed" | "canceled" | "completed" = "confirmed") => {
    const { lead } = await seedLead(tenant.business, { name, status: "booked", phone: "5125550142" }, { status: "sent" });
    await seedBooking(tenant.business, lead, { start: new Date(Date.now() + offsetDays * day), status, note: name === "Ann Upcoming" ? "Dog in the yard" : "" });
  };
  await mk(acme, "Ann Upcoming", 2);
  await mk(acme, "Bob Done", -5, "completed");
  await mk(acme, "Cal Canceled", 3, "canceled");
  await mk(acme, "Dee Too Old", -45);
  await mk(acme, "Eve Too Far", 150);
  await mk(rival, "Rita Rival", 2);
});

async function fetchFeed(token: string) {
  const res = await feed(new NextRequest(`${ORIGIN}/api/calendar/${token}`, { headers: { "x-forwarded-for": "198.51.100.4" } }), { params: Promise.resolve({ token }) });
  return { res, body: await res.text() };
}

describe("calendar feed", () => {
  it("serves this business's appointments as a calendar", async () => {
    const { res, body } = await fetchFeed(`${acme.business.calendarToken}.ics`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("private, max-age=300");
    const unfolded = body.replace(/\r\n /g, "");
    expect(unfolded).toMatch(/^BEGIN:VCALENDAR\r\n/);
    expect(unfolded).toContain("X-WR-CALNAME:Acme Remodeling appointments");
    expect(unfolded).toContain("SUMMARY:Estimate visit: Ann Upcoming");
    expect(unfolded).toContain("SUMMARY:Estimate visit: Bob Done");
    expect(unfolded).toContain("Note: Dog in the yard");
    expect(unfolded).toContain("Phone: (512) 555-0142");
    expect(unfolded).toContain("Estimate: $500 – $900");
    expect(unfolded).not.toContain("Cal Canceled");
    expect(unfolded).not.toContain("Dee Too Old");
    expect(unfolded).not.toContain("Eve Too Far");
    expect(unfolded).not.toContain("Rita Rival");
    expect(unfolded.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  });

  it("works without the .ics ending and answers 404 to an unknown address", async () => {
    expect((await fetchFeed(acme.business.calendarToken)).res.status).toBe(200);
    expect((await fetchFeed("x".repeat(32))).res.status).toBe(404);
    expect((await fetchFeed("../etc")).res.status).toBe(404);
  });

  it("stops serving the old address after a reset", async () => {
    const res = await call<CalendarLinks, Record<string, string>>(resetLink, { method: "POST", path: "/api/app/bookings/calendar-link", params: {}, cookie: acme.cookie });
    expect(res.status).toBe(200);
    expect(res.data.url).toMatch(new RegExp(`^${ORIGIN}/api/calendar/[A-Za-z0-9_-]{16,}\\.ics$`));
    expect(res.data.webcalUrl).toBe(res.data.url.replace("http:", "webcal:"));
    expect(res.data.url).not.toContain(acme.business.calendarToken);

    expect((await fetchFeed(`${acme.business.calendarToken}.ics`)).res.status).toBe(404);
    const fresh = res.data.url.split("/").at(-1) ?? "";
    const { res: ok, body } = await fetchFeed(fresh);
    expect(ok.status).toBe(200);
    expect(body).toContain("Ann Upcoming");
    // The other business's address is untouched.
    expect((await fetchFeed(rival.business.calendarToken)).res.status).toBe(200);
  });
});
