import { z } from "zod";
import { publicRoute } from "@/server/http/route";
import { notFound } from "@/server/http/errors";
import { bookingDto, leadByToken } from "@/server/leads/view";
import { bookSlot } from "@/server/booking/service";

export const dynamic = "force-dynamic";

const body = z.object({
  start: z.string().max(40),
  address: z.string().trim().max(240),
  phone: z.string().trim().max(32).optional(),
  note: z.string().trim().max(1000).optional(),
});

/** Books an arrival window for this request. 409 when the window was just taken. */
export const POST = publicRoute<z.infer<typeof body>, undefined, { token: string }>({ body, limit: { name: "book", limit: 20, windowMs: 10 * 60_000 } }, async ({ params, body }) => {
  const found = await leadByToken(params.token);
  if (!found) throw notFound();
  const booking = await bookSlot(found.lead, body);
  return { booking: bookingDto(found.business, found.lead, booking) };
});
