import { appRoute } from "@/server/http/route";
import { appointmentsBetween, bookForLead, createBookingSchema, rangeQuerySchema, type RangeQuery } from "@/server/booking/dashboard";
import type { CreateBookingRequest } from "@/lib/dto/bookings";

export const dynamic = "force-dynamic";

/** Appointments starting on the business-local days `from` to `to` (yyyy-mm-dd, inclusive). */
export const GET = appRoute<undefined, RangeQuery>({ query: rangeQuerySchema }, async ({ business, query }) => ({ appointments: await appointmentsBetween(business, query) }));

/** Books an open window, or a time the contractor typed in, for one of the business's open requests. */
export const POST = appRoute<CreateBookingRequest>({ body: createBookingSchema, limit: { name: "booking-create", limit: 60, windowMs: 60_000 } }, async ({ business, body }) => Response.json(await bookForLead(business, body)));
