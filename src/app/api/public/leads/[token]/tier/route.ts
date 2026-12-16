import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db/client";
import { publicRoute } from "@/server/http/route";
import { badRequest, notFound } from "@/server/http/errors";
import { leadByToken } from "@/server/leads/view";
import { latestEstimate } from "@/server/leads/estimate-job";

export const dynamic = "force-dynamic";

const body = z.object({ tierKey: z.string().max(80) });

/** Remembers which good / better / best option the customer is interested in. */
export const POST = publicRoute<z.infer<typeof body>, undefined, { token: string }>({ body, limit: { name: "tier", limit: 60, windowMs: 60_000 } }, async ({ params, body }) => {
  const found = await leadByToken(params.token);
  if (!found) throw notFound();
  const estimate = await latestEstimate(found.lead.id);
  if (!estimate?.tiers.some((t) => t.key === body.tierKey)) throw badRequest("That option is not part of this estimate.");
  const db = await getDb();
  await db.update(schema.leads).set({ tierKey: body.tierKey, updatedAt: new Date() }).where(eq(schema.leads.id, found.lead.id));
  return { ok: true };
});
