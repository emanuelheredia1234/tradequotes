import { NextResponse } from "next/server";
import { appRoute } from "@/server/http/route";
import { emailPreview } from "@/server/leads/dashboard";

export const dynamic = "force-dynamic";

/** A stored email about this request, for the preview dialog. Customer contact details inside: never cached. */
export const GET = appRoute<undefined, undefined, { id: string; emailId: string }>({}, async ({ params, business }) =>
  NextResponse.json({ email: await emailPreview(business.id, params.id, params.emailId) }, { headers: { "Cache-Control": "private, no-store" } }),
);
