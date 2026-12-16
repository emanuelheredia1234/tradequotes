import { z } from "zod";
import { publicRoute } from "@/server/http/route";
import { notFound } from "@/server/http/errors";
import { bookingByToken, cancelBooking } from "@/server/booking/service";
import { bookingDto } from "@/server/leads/view";

export const dynamic = "force-dynamic";

const body = z.object({ reason: z.string().trim().max(500).optional() });

/** Cancels an appointment and frees its window for someone else. */
export const POST = publicRoute<z.infer<typeof body>, undefined, { token: string }>({ body, limit: { name: "cancel", limit: 20, windowMs: 10 * 60_000 } }, async ({ params, body }) => {
  const found = await bookingByToken(params.token);
  if (!found) throw notFound("This appointment link is not valid.");
  const booking = await cancelBooking(found.booking, found.lead, found.business, { reason: body.reason, by: "customer" });
  return { booking: bookingDto(found.business, found.lead, booking) };
});
