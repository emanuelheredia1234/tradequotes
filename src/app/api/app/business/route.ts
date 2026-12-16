import { IANAZone } from "luxon";
import { z } from "zod";
import { businessForUser } from "@/server/auth/current";
import { createBusiness } from "@/server/businesses/service";
import { badRequest } from "@/server/http/errors";
import { userRoute } from "@/server/http/route";
import { enqueue } from "@/server/jobs/queue";
import { isKnownTrade } from "@/server/trades";
import type { Business, User } from "@/server/db/schema";

const NAME_MAX = 120;

// Only a size limit for the name: it is judged with the other fields below, so every problem is reported at once.
const body = z.strictObject({
  name: z.string({ error: "Enter your business name." }).trim().max(1000, { error: `Use ${NAME_MAX} characters or fewer.` }),
  websiteUrl: z.string().trim().max(300, { error: "That address is too long." }).nullish(),
  tradeId: z.string().trim().max(60).nullish(),
  timezone: z.string().trim().max(60).nullish(),
});

type Input = z.infer<typeof body>;

/**
 * Contractors type "acmeroofing.com", not a full URL. Returns an http(s) URL,
 * or null when the text cannot be a public website address.
 */
function normalizeWebsite(input: string): string | null {
  const withScheme = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  // A website has a domain name; a bare IP address is never a contractor's site.
  if (url.username || url.password || !/^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(url.hostname)) return null;
  url.hash = "";
  return url.toString();
}

// Creations in progress, by user. A double tap on the button sends two requests
// at once; the second waits for the first instead of making a second business.
const creating = new Map<string, Promise<Business>>();

async function findOrCreate(user: User, input: Input): Promise<Business> {
  const existing = await businessForUser(user.id);
  if (existing) return existing;

  const fields: Record<string, string> = {};
  if (input.name.length < 2) fields.name = "Enter your business name.";
  else if (input.name.length > NAME_MAX) fields.name = `Use ${NAME_MAX} characters or fewer.`;
  const websiteUrl = input.websiteUrl ? normalizeWebsite(input.websiteUrl) : null;
  if (input.websiteUrl && !websiteUrl) fields.websiteUrl = "Enter a website address like yourbusiness.com, or leave this empty.";
  if (input.tradeId && !isKnownTrade(input.tradeId)) fields.tradeId = "Choose a trade from the list.";
  if (input.timezone && !IANAZone.isValidZone(input.timezone)) fields.timezone = "Choose a time zone from the list.";
  if (Object.keys(fields).length) throw badRequest("Please check the highlighted fields.", fields);

  const business = await createBusiness(user, { name: input.name, websiteUrl, tradeId: input.tradeId, timezone: input.timezone });
  if (websiteUrl) {
    await enqueue("business.analyze_website", { businessId: business.id }, { dedupeKey: `analyze-site:${business.id}`, priority: 20, businessId: business.id });
  }
  return business;
}

/** First-run setup. A user has one business: asking again returns the one they have. */
export const POST = userRoute({ body, limit: { name: "business-create", limit: 30, windowMs: 60 * 60_000 } }, async ({ user, body }) => {
  let pending = creating.get(user.id);
  if (!pending) {
    pending = findOrCreate(user, body).finally(() => creating.delete(user.id));
    creating.set(user.id, pending);
  }
  const business = await pending;
  return { redirect: "/app/onboarding", business: { id: business.id, name: business.name, slug: business.slug } };
});
