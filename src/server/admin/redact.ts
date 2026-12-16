import "server-only";

const EMAIL = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}/gi;
const URL_LIKE = /\bhttps?:\/\/[^\s"'<>]+/gi;
const PHONE = /\+?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b|\d{10,}/g;
// Long opaque strings are usually tokens or keys that a provider echoed back.
const TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g;

/**
 * An error message fit for the operator's screen: email addresses, links
 * (which can carry capability tokens), phone numbers and token-like strings
 * are replaced, and the text is cut to a readable length.
 */
export function redact(message: string | null | undefined, max = 400): string {
  const text = (message ?? "")
    .replace(URL_LIKE, "[link]")
    .replace(EMAIL, "[email]")
    .replace(PHONE, "[number]")
    .replace(TOKEN, "[hidden]")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text || "No error message was recorded.";
}
