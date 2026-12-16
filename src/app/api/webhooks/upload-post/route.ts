import { NextResponse } from "next/server";
import { readBodyCapped } from "@/server/http/body";
import { publicRoute } from "@/server/http/route";
import { handleWebhook } from "@/server/social/publish";

// The signature is checked over the exact bytes received, which needs Node's crypto and the raw body.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Provider payloads are a few hundred bytes; anything far larger is not one of them. */
const MAX_BODY_BYTES = 256 * 1024;

/**
 * Upload-Post webhook. Answers within milliseconds: the delivery only queues
 * work (a status read or an account sync). A 4xx tells the provider not to
 * retry; a 5xx asks it to.
 */
export const POST = publicRoute({ limit: { name: "upload-post-webhook", limit: 600, windowMs: 60_000 } }, async ({ req }) => {
  // Read in pieces: a chunked delivery declares no length, and the cap must hold before the signature is even checked.
  const raw = new Uint8Array(await readBodyCapped(req, MAX_BODY_BYTES, "Payload too large."));
  const reply = await handleWebhook(req.headers, raw);
  return NextResponse.json(reply.body, { status: reply.status });
});
