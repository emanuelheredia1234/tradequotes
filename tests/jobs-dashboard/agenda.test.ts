import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "@/server/db/client";
import { jobsAgenda, pastAppointments, weekStart, weekView } from "@/server/booking/dashboard";
import { createTenant, seedBooking, seedLead, type Tenant } from "./helpers";

afterAll(closeDb);

const at = (iso: string) => new Date(iso);

async function book(tenant: Tenant, startIso: string, status: "confirmed" | "completed" | "no_show" | "canceled" = "confirmed", name = startIso) {
  const { lead } = await seedLead(tenant.business, { status: "booked", name });
  return seedBooking(tenant.business, lead, { start: at(startIso), status });
}

describe("agenda in America/Los_Angeles", () => {
  let tenant: Tenant;
  // Wednesday Jan 9, 2030, 11:30 pm in Los Angeles is already Thursday in UTC.
  const now = at("2030-01-10T07:30:00Z");

  beforeAll(async () => {
    tenant = await createTenant("Pacific Remodeling", { timezone: "America/Los_Angeles" });
    await book(tenant, "2030-01-09T18:00:00Z", "completed", "Earlier today"); // Wed 10 am local, done
    await book(tenant, "2030-01-10T07:45:00Z", "confirmed", "Late tonight"); // Wed 11:45 pm local
    await book(tenant, "2030-01-10T08:30:00Z", "confirmed", "Just after midnight"); // Thu 12:30 am local, same UTC day as the one before
    await book(tenant, "2030-01-14T07:00:00Z", "confirmed", "Sunday night"); // Sun 11 pm local, Monday in UTC
    await book(tenant, "2030-01-14T08:30:00Z", "confirmed", "Monday early"); // Mon 12:30 am local: next week
    await book(tenant, "2030-01-11T18:00:00Z", "canceled", "Canceled Friday");
    await book(tenant, "2030-01-08T18:00:00Z", "confirmed", "Yesterday, not marked");
  });

  it("splits Today, Tomorrow, This week and Later on the local clock", async () => {
    const { groups } = await jobsAgenda(tenant.business, now);
    const names = Object.fromEntries(groups.map((g) => [g.key, g.items.map((i) => i.customerName)]));
    expect(groups.map((g) => g.label)).toEqual(["Today", "Tomorrow", "This week", "Later"]);
    expect(names).toEqual({
      today: ["Earlier today", "Late tonight"],
      tomorrow: ["Just after midnight"],
      week: ["Sunday night"],
      later: ["Monday early"],
    });
    const late = groups[0].items[1];
    expect(late).toMatchObject({ day: "2030-01-09", dayLabel: "Wed, Jan 9", timeLabel: "11:45 pm – 1:45 am", started: true });
    expect(groups[1].items[0]).toMatchObject({ day: "2030-01-10", started: false });
  });

  it("counts today and the rest of the week, and past visits still to mark", async () => {
    const { overview } = await jobsAgenda(tenant.business, now);
    expect(overview).toMatchObject({ todayCount: 2, weekCount: 4, unmarkedCount: 1, bookingEnabled: true });
    expect(overview.nextOpenLabel).toMatch(/^Thu, Jan 10 · /);
    expect(overview.noOpenSoon).toBe(false);
  });

  it("lists the last 30 days newest first, canceled ones included", async () => {
    const past = await pastAppointments(tenant.business, now);
    expect(past.map((p) => [p.customerName, p.status])).toEqual([["Yesterday, not marked", "confirmed"]]);
    const later = await pastAppointments(tenant.business, at("2030-01-20T20:00:00Z"));
    expect(later.map((p) => p.customerName)).toEqual(["Monday early", "Sunday night", "Canceled Friday", "Just after midnight", "Late tonight", "Earlier today", "Yesterday, not marked"]);
    expect(later.find((p) => p.status === "canceled")).toBeDefined();
  });

  it("builds the week from Monday to Sunday in local days", async () => {
    const week = await weekView(tenant.business, undefined, now);
    expect(week).toMatchObject({ start: "2030-01-07", previous: "2029-12-31", next: "2030-01-14", label: "Jan 7 – 13, 2030", isCurrent: true });
    expect(week.days.map((d) => d.weekday)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(week.days.find((d) => d.isToday)?.day).toBe("2030-01-09");
    expect(week.days[6].items.map((i) => i.customerName)).toEqual(["Sunday night"]);
    // Canceled appointments are not drawn in the week.
    expect(week.days[4].items).toEqual([]);
    const next = await weekView(tenant.business, "2030-01-16", now);
    expect(next.start).toBe("2030-01-14");
    expect(next.days[0].items.map((i) => i.customerName)).toEqual(["Monday early"]);
  });

  it("reads an unusable week as the current one", () => {
    expect(weekStart("not-a-date", "America/Los_Angeles", now).toISODate()).toBe("2030-01-07");
    expect(weekStart("2099-01-01", "America/Los_Angeles", now).toISODate()).toBe("2030-01-07");
  });
});

describe("agenda in Pacific/Honolulu", () => {
  let tenant: Tenant;
  // Sunday Jan 13, 2030, 10 pm in Honolulu is Monday morning in UTC, and the last evening of the week.
  const now = at("2030-01-14T08:00:00Z");

  beforeAll(async () => {
    tenant = await createTenant("Island Builders", { timezone: "Pacific/Honolulu" });
    await book(tenant, "2030-01-13T20:00:00Z", "confirmed", "Sunday morning"); // Sun 10 am local
    await book(tenant, "2030-01-14T09:00:00Z", "confirmed", "Sunday late"); // Sun 11 pm local
    await book(tenant, "2030-01-14T18:00:00Z", "confirmed", "Monday"); // Mon 8 am local
    await book(tenant, "2030-01-15T18:00:00Z", "confirmed", "Tuesday"); // Tue 8 am local
  });

  it("puts Monday under Tomorrow and leaves This week empty on a Sunday", async () => {
    const { groups, overview } = await jobsAgenda(tenant.business, now);
    expect(groups.map((g) => [g.key, g.items.map((i) => i.customerName)])).toEqual([
      ["today", ["Sunday morning", "Sunday late"]],
      ["tomorrow", ["Monday"]],
      ["later", ["Tuesday"]],
    ]);
    expect(overview).toMatchObject({ todayCount: 2, weekCount: 2 });
    expect(overview.timezoneLabel).toMatch(/Hawaii|Honolulu/);
  });

  it("starts the week view on the local Monday", async () => {
    const week = await weekView(tenant.business, undefined, now);
    expect(week.start).toBe("2030-01-07");
    expect(week.days[6].items.map((i) => i.customerName)).toEqual(["Sunday morning", "Sunday late"]);
    const next = await weekView(tenant.business, week.next, now);
    expect(next.days[0].items.map((i) => i.customerName)).toEqual(["Monday"]);
  });
});

describe("booking warnings", () => {
  it("warns when booking is off or nothing opens within 48 hours", async () => {
    const off = await createTenant("Closed Co", { booking: { enabled: false } });
    expect((await jobsAgenda(off.business)).overview).toMatchObject({ bookingEnabled: false, nextOpenLabel: null, noOpenSoon: false });

    const later = await createTenant("Busy Co", { booking: { minNoticeHours: 72 } });
    const { overview } = await jobsAgenda(later.business);
    expect(overview.nextOpenLabel).not.toBeNull();
    expect(overview.noOpenSoon).toBe(true);
  });
});
