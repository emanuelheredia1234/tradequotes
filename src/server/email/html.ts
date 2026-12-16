import "server-only";

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Escapes text for use in HTML content and in double- or single-quoted attributes. */
export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ENTITIES[ch]);
}

/** Escaped text with its line breaks kept, for free-form input such as a customer's description. */
export function escMultiline(value: string): string {
  return value
    .split(/\r?\n/)
    .map((line) => esc(line))
    .join("<br>");
}

const SAFE_SCHEMES = /^(https?:\/\/|mailto:|tel:)/i;

/**
 * Attribute-ready URL. Anything that is not a web, mail or phone link becomes
 * "#": every URL we render is built by the app, so an unexpected scheme can
 * only mean user input leaked into a link, and `javascript:` must never ship.
 */
export function safeHref(url: string): string {
  const trimmed = url.trim();
  return SAFE_SCHEMES.test(trimmed) ? esc(trimmed) : "#";
}

/**
 * Collapses a value to one clean line. Subjects, preheaders and display names
 * end up in message headers, where a stray line break would let user input
 * (a business or customer name) inject headers of its own.
 */
export function oneLine(value: string): string {
  return value
    .replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
