import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";
import type { LeadSubmission } from "@/lib/api";
import { activeServices } from "@/server/businesses/service";
import { closeDb } from "@/server/db/client";
import { resetEnvCache } from "@/server/env";
import { MAX_JSON_BYTES } from "@/server/http/route";
import { MAX_REQUESTS_PER_BUSINESS_PER_HOUR, MAX_REQUESTS_PER_INBOX_PER_DAY } from "@/server/leads/intake";
import { resetRateLimits } from "@/server/security/rate-limit";
import { POST as submitLead } from "@/app/api/public/leads/route";
import { POST as addLeadPhoto } from "@/app/api/public/leads/[token]/photos/route";
import { POST as uploadPostWebhook } from "@/app/api/webhooks/upload-post/route";
import { PATCH as patchLead } from "@/app/api/app/leads/[id]/route";
import { POST as recalculate } from "@/app/api/app/leads/[id]/estimate/recalculate/route";
import nextConfig from "../../next.config";
import { createTenant, seedLead } from "../leads-dashboard/helpers";
import { ORIGIN, useLocalStorage, type Tenant } from "../media/helpers";

let cleanup: () => Promise<void>;
let acme: Tenant;

beforeAll(async () => {
  ({ cleanup } = await useLocalStorage());
  acme = await createTenant("Acme Remodeling");
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await cleanup();
  await closeDb();
});

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/**
 * A body sent without Content-Length, in 64 KB pieces, that counts how much
 * the server pulled. A server that buffers before checking reads all of it.
 */
function endlessBody(totalBytes: number, first = ""): { stream: ReadableStream<Uint8Array>; pulled: () => number } {
  let sent = 0;
  const chunk = new Uint8Array(64 * 1024).fill(0x20);
  const head = new TextEncoder().encode(first);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) return controller.close();
      const piece = sent === 0 && head.length ? head : chunk;
      sent += piece.byteLength;
      controller.enqueue(piece);
    },
  });
  return { stream, pulled: () => sent };
}

function streamed(path: string, stream: ReadableStream<Uint8Array>, headers: Record<string, string>): NextRequest {
  // `duplex` is required for a streamed body in Node but missing from the RequestInit type in use.
  const init = { method: "POST", headers: { origin: ORIGIN, "x-forwarded-for": "203.0.113.70", ...headers }, body: stream, duplex: "half" };
  return new NextRequest(ORIGIN + path, init as ConstructorParameters<typeof NextRequest>[1]);
}

describe("request bodies are capped while they stream in", () => {
  it("refuses a JSON body over the limit on a signed-in route, without reading all of it", async () => {
    const { lead } = await seedLead(acme.business);
    const body = endlessBody(50 * 1024 * 1024, '{"notes":"');
    const res = await (patchLead as unknown as Handler)(streamed(`/api/app/leads/${lead.id}`, body.stream, { "content-type": "application/json", cookie: acme.cookie }), { params: Promise.resolve({ id: lead.id }) });
    expect(res.status).toBe(413);
    expect(body.pulled()).toBeLessThan(MAX_JSON_BYTES + 256 * 1024);
  });

  it("refuses a declared length over the limit before reading anything", async () => {
    const body = endlessBody(1024);
    const res = await (submitLead as unknown as Handler)(streamed("/api/public/leads", body.stream, { "content-type": "application/json", "content-length": String(MAX_JSON_BYTES + 1) }), { params: Promise.resolve({}) });
    expect(res.status).toBe(413);
  });

  it("refuses an oversized webhook delivery sent in chunks", async () => {
    process.env.UPLOAD_POST_WEBHOOK_SECRET = "whsec-test";
    resetEnvCache();
    try {
      const body = endlessBody(20 * 1024 * 1024);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = createHmac("sha256", "whsec-test").update(`${timestamp}.`).digest("hex");
      const res = await (uploadPostWebhook as unknown as Handler)(
        streamed("/api/webhooks/upload-post", body.stream, { "content-type": "application/json", "x-upload-post-timestamp": timestamp, "x-upload-post-signature": signature }),
        { params: Promise.resolve({}) },
      );
      expect(res.status).toBe(413);
      expect(body.pulled()).toBeLessThan(2 * 1024 * 1024);
    } finally {
      delete process.env.UPLOAD_POST_WEBHOOK_SECRET;
      resetEnvCache();
    }
  });

  it("refuses an oversized photo added to a submitted request, without buffering it", async () => {
    const { lead } = await seedLead(acme.business);
    const boundary = "----tqboundary";
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`;
    const body = endlessBody(200 * 1024 * 1024, head);
    const res = await (addLeadPhoto as unknown as Handler)(
      streamed(`/api/public/leads/${lead.publicToken}/photos`, body.stream, { "content-type": `multipart/form-data; boundary=${boundary}` }),
      { params: Promise.resolve({ token: lead.publicToken }) },
    );
    expect(res.status).toBe(413);
    expect(body.pulled()).toBeLessThan(14 * 1024 * 1024);
  });
});

describe("the public quote form cannot be used to mail one inbox or flood one business", () => {
  async function submission(tenant: Tenant, email: string): Promise<LeadSubmission> {
    const [service] = (await activeServices(tenant.business.id)).filter((s) => s.questions.every((q) => !q.required));
    return {
      slug: tenant.business.slug,
      serviceKey: service?.key ?? null,
      answers: {},
      customService: service ? undefined : "Small repair",
      description: "Please take a look.",
      timing: "two_weeks",
      postalCode: "78701",
      name: "Casey Customer",
      email,
      phone: "",
      photoIds: [],
      consentText: "",
      elapsedMs: 30_000,
    } as LeadSubmission;
  }

  function post(body: unknown, ip: string): NextRequest {
    return new NextRequest(ORIGIN + "/api/public/leads", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": ip }, body: JSON.stringify(body) });
  }

  it("stops naming one inbox after the daily cap across all businesses, whatever address the sender claims", async () => {
    const victim = "target.inbox@example.com";
    const others = await Promise.all([createTenant("Other One"), createTenant("Other Two"), createTenant("Other Three")]);
    // Spread over businesses so the per-business, per-address limit (4 a day) is never what stops it.
    for (let i = 0; i < MAX_REQUESTS_PER_INBOX_PER_DAY; i++) await seedLead(others[i % 3].business, { email: victim }, null, 5);
    const target = await createTenant("Fresh Business");
    const res = await (submitLead as unknown as Handler)(post(await submission(target, victim), "198.51.100.1"), { params: Promise.resolve({}) });
    expect(res.status).toBe(429);
    const other = await (submitLead as unknown as Handler)(post(await submission(target, "someone.else@example.com"), "198.51.100.2"), { params: Promise.resolve({}) });
    expect(other.status).toBe(200);
  });

  it("takes at most the hourly cap of requests for one business, from any number of addresses", async () => {
    const busy = await createTenant("Busy Business");
    for (let i = 0; i < MAX_REQUESTS_PER_BUSINESS_PER_HOUR; i++) await seedLead(busy.business, {}, null, 5);
    const res = await (submitLead as unknown as Handler)(post(await submission(busy, "new.customer@example.com"), "198.51.100.3"), { params: Promise.resolve({}) });
    expect(res.status).toBe(429);
  });
});

describe("costly dashboard actions are capped per business, not only per address", () => {
  it("limits estimate recalculation however many addresses the requests claim", async () => {
    const { lead } = await seedLead(acme.business, { status: "needs_review" });
    const statuses: number[] = [];
    for (let i = 0; i < 62; i++) {
      const req = new NextRequest(`${ORIGIN}/api/app/leads/${lead.id}/estimate/recalculate`, { method: "POST", headers: { origin: ORIGIN, cookie: acme.cookie, "x-forwarded-for": `192.0.2.${i}` } });
      statuses.push((await (recalculate as unknown as Handler)(req, { params: Promise.resolve({ id: lead.id }) })).status);
    }
    expect(statuses.slice(0, 60).every((s) => s !== 429)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe("Content-Security-Policy", () => {
  async function headersFor(path: string): Promise<Record<string, string>> {
    const rules = (await nextConfig.headers?.()) ?? [];
    const out: Record<string, string> = {};
    for (const rule of rules) {
      // Next's path-to-regexp sources here are either a negative lookahead group or a ":path*" prefix.
      const source = rule.source.replace(/:path\*$/, ".*").replace(/^\/\(\(\?!(.*)\)\.\*\)$/, "/(?!$1).*");
      if (new RegExp(`^${source}$`).test(path)) for (const h of rule.headers) out[h.key.toLowerCase()] = h.value;
    }
    return out;
  }

  it("is sent on pages, forbids plugins, foreign scripts and base hijacking, and keeps framing to this site", async () => {
    const csp = (await headersFor("/app/leads"))["content-security-policy"];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toMatch(/frame-ancestors 'self'/);
    expect(csp).not.toMatch(/script-src[^;]*(https?:|\*)/);
  });

  it("lets other sites frame only the quote form", async () => {
    expect((await headersFor("/q/acme"))["content-security-policy"]).toContain("frame-ancestors *");
    expect((await headersFor("/e/token"))["content-security-policy"]).toContain("frame-ancestors 'self'");
  });

  it("leaves media files their own sandboxing policy", async () => {
    expect((await headersFor("/m/ast_x/orig.jpg"))["content-security-policy"]).toBeUndefined();
  });
});
