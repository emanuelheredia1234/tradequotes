import "server-only";
import { env } from "./env";

export interface LegalInfo {
  /** Who runs this installation, as named in the privacy policy and terms. */
  operatorName: string;
  /** Where privacy and support requests go; null when the operator has not set one. */
  supportEmail: string | null;
}

/** Operator details for the legal pages, which are prerendered: configuration only, no database or request data. */
export function legalInfo(): LegalInfo {
  const name = env().LEGAL_NAME?.trim();
  const email = env().SUPPORT_EMAIL?.trim();
  return {
    operatorName: name || "the operator of this TradeQuotes site",
    // A malformed address would render as a broken mail link, so it is treated as not set.
    supportEmail: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
  };
}
