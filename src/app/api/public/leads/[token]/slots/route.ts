import type { SlotsResponse } from "@/lib/api";
import { TIMEZONES } from "@/lib/defaults";
import { publicRoute } from "@/server/http/route";
import { notFound } from "@/server/http/errors";
import { leadByToken, slotDto } from "@/server/leads/view";
import { openSlots } from "@/server/booking/service";
import { groupByDay } from "@/server/booking/slots";

export const dynamic = "force-dynamic";

/** Every open arrival window for the business behind this request, grouped by day. */
export const GET = publicRoute<undefined, undefined, { token: string }>({ limit: { name: "slots", limit: 120, windowMs: 60_000 } }, async ({ params }) => {
  const found = await leadByToken(params.token);
  if (!found) throw notFound();
  const slots = await openSlots(found.business);
  const zone = found.business.timezone;
  const response: SlotsResponse = {
    days: groupByDay(slots).map((d) => ({ day: d.day, dayLabel: d.dayLabel, slots: d.slots.map(slotDto) })),
    timezoneLabel: TIMEZONES.find((t) => t.id === zone)?.label ?? zone.replace(/_/g, " "),
  };
  return response as unknown as Record<string, unknown>;
});
