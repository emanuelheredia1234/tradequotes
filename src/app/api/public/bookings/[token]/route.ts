import type { SlotsResponse } from "@/lib/api";
import { TIMEZONES } from "@/lib/defaults";
import { publicRoute } from "@/server/http/route";
import { notFound } from "@/server/http/errors";
import { bookingByToken, openSlots } from "@/server/booking/service";
import { groupByDay } from "@/server/booking/slots";
import { slotDto } from "@/server/leads/view";

export const dynamic = "force-dynamic";

/** Open windows an existing appointment could move to (its own window counts as free). */
export const GET = publicRoute<undefined, undefined, { token: string }>({ limit: { name: "booking-slots", limit: 120, windowMs: 60_000 } }, async ({ params }) => {
  const found = await bookingByToken(params.token);
  if (!found) throw notFound("This appointment link is not valid.");
  const slots = await openSlots(found.business, { excludeBookingId: found.booking.id });
  const zone = found.business.timezone;
  const response: SlotsResponse = {
    days: groupByDay(slots).map((d) => ({ day: d.day, dayLabel: d.dayLabel, slots: d.slots.map(slotDto) })),
    timezoneLabel: TIMEZONES.find((t) => t.id === zone)?.label ?? zone.replace(/_/g, " "),
  };
  return response as unknown as Record<string, unknown>;
});
