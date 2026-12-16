/**
 * Browser side of the quote-form funnel events. Runs only in event handlers
 * and effects; nothing here may carry personal data (no names, emails,
 * phone numbers, ZIP codes or free text).
 */

export type FunnelEvent = "form_view" | "form_start" | "form_step" | "photo_upload" | "booking_started";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const VISITOR_KEY = "tq:visitor";

/** Random id from the browser's CSPRNG, letters and digits only. */
export function randomId(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
  let out = "";
  // 248 is the largest multiple of 62 below 256: rejecting bytes above it keeps every character equally likely.
  for (const byte of bytes) {
    if (byte < 248) out += ALPHABET[byte % 62];
    if (out.length === length) return out;
  }
  return out + randomId(length - out.length);
}

let memoryVisitor: string | null = null;

/**
 * Anonymous id that ties one person's form events together. Kept in
 * localStorage; in browsers that block storage it lives for the page only.
 */
export function visitorId(): string {
  try {
    const stored = window.localStorage.getItem(VISITOR_KEY);
    if (stored && /^[A-Za-z0-9_-]{8,64}$/.test(stored)) return stored;
    const fresh = randomId(22);
    window.localStorage.setItem(VISITOR_KEY, fresh);
    return fresh;
  } catch {
    memoryVisitor ??= randomId(22);
    return memoryVisitor;
  }
}

type Meta = Record<string, string | number | boolean | null>;

/** Fire-and-forget: a lost event must never get in the way of the person filling in the form. */
export function sendEvent(slug: string, type: FunnelEvent, opts: { src?: string | null; meta?: Meta } = {}): void {
  const body = JSON.stringify({
    slug,
    type,
    visitorId: visitorId(),
    ...(opts.src ? { src: opts.src.slice(0, 32) } : {}),
    ...(opts.meta ? { meta: opts.meta } : {}),
  });
  try {
    if (navigator.sendBeacon?.("/api/public/events", body)) return;
  } catch {
    // Some in-app browsers expose sendBeacon but throw when it is called; fetch below covers them.
  }
  void fetch("/api/public/events", {
    method: "POST",
    body,
    keepalive: true,
    credentials: "same-origin",
  }).catch(() => undefined);
}
