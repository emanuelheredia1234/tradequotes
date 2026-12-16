import { randomBytes, randomInt } from "node:crypto";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes (0/o, 1/l/i)

function randomString(length: number, alphabet: string): string {
  // Rejection sampling keeps the distribution uniform for any alphabet size.
  const out: string[] = [];
  const max = 256 - (256 % alphabet.length);
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < max) out.push(alphabet[byte % alphabet.length]);
      if (out.length === length) break;
    }
  }
  return out.join("");
}

export type IdPrefix =
  | "usr"
  | "biz"
  | "ast"
  | "svc"
  | "cmp"
  | "crv"
  | "pst"
  | "led"
  | "est"
  | "bkg"
  | "eml"
  | "job"
  | "whk"
  | "itm";

/** Prefixed, sortable-by-nothing, 131-bit random id, e.g. `led_4Fq…`. */
export function newId(prefix: IdPrefix): string {
  return `${prefix}_${randomString(22, ALPHABET)}`;
}

/** Unguessable capability token for public links (estimate, booking, unsubscribe). */
export function newToken(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

/** Short human-friendly code for tracked links, e.g. `k7m2xq`. */
export function newLinkCode(length = 7): string {
  return randomString(length, LOWER);
}

export function randomSeed(): number {
  return randomInt(1, 2 ** 31 - 1);
}
