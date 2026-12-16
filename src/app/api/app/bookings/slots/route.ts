import { z } from "zod";
import { appRoute } from "@/server/http/route";
import { contractorSlots } from "@/server/booking/dashboard";

export const dynamic = "force-dynamic";

const query = z.strictObject({ exclude: z.string().max(60).optional() });

/** Open windows for the next weeks. `exclude` frees the window of the appointment being moved. */
export const GET = appRoute<undefined, z.infer<typeof query>>({ query }, async ({ business, query: q }) => Response.json(await contractorSlots(business, q.exclude || undefined)));
