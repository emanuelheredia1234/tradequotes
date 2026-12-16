import { NextResponse } from "next/server";
import { tooLarge } from "@/server/http/errors";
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
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) throw tooLarge("Payload too large.");
  const raw = new Uint8Array(await req.arrayBuffer());
  if (raw.byteLength > MAX_BODY_BYTES) throw tooLarge("Payload too large.");
  const reply = await handleWebhook(req.headers, raw);
  return NextResponse.json(reply.body, { status: reply.status });
});
