import { appRoute } from "@/server/http/route";
import { resetCalendarLink } from "@/server/booking/dashboard";

export const dynamic = "force-dynamic";

/** Issues a new private calendar address; the old one stops working at once. */
export const POST = appRoute({ limit: { name: "calendar-link", limit: 10, windowMs: 60 * 60_000 } }, async ({ business }) => Response.json(await resetCalendarLink(business)));
