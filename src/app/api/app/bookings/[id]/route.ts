import { appRoute } from "@/server/http/route";
import { applyBookingAction, bookingActionSchema } from "@/server/booking/dashboard";
import type { BookingAction, BookingActionResult } from "@/lib/dto/bookings";

export const dynamic = "force-dynamic";

/** Mark done, no-show, undo, move to another open window or cancel (the customer is emailed when it moves or is canceled). Repeating a mark or a cancel answers `changed: false`. */
export const PATCH = appRoute<BookingAction, undefined, { id: string }>({ body: bookingActionSchema, limit: { name: "booking-action", limit: 60, windowMs: 60_000 } }, async ({ business, params, body }) => {
  const result: BookingActionResult = await applyBookingAction(business, params.id, body);
  return Response.json(result);
});
