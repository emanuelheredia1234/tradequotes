import { z } from "zod";
import { publicRoute } from "@/server/http/route";
import { notFound } from "@/server/http/errors";
import { bookingByToken, rescheduleBooking } from "@/server/booking/service";
import { bookingDto } from "@/server/leads/view";

export const dynamic = "force-dynamic";

const body = z.object({ start: z.string().max(40) });

/** Moves an appointment to another open window. */
export const POST = publicRoute<z.infer<typeof body>, undefined, { token: string }>({ body, limit: { name: "reschedule", limit: 20, windowMs: 10 * 60_000 } }, async ({ params, body }) => {
  const found = await bookingByToken(params.token);
  if (!found) throw notFound("This appointment link is not valid.");
  const booking = await rescheduleBooking(found.booking, found.lead, found.business, body.start);
  return { booking: bookingDto(found.business, found.lead, booking) };
});
