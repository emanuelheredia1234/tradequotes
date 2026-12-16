import "server-only";
import type { Inline, Rich } from "../blocks";
import { phoneLink } from "./shared";

/** Pieces shared by the notifications that go to the contractor. */

export interface DetailRow {
  label: string;
  value: Rich;
}

/** Tap-to-call row, left out when the customer gave no usable number. */
export function phoneRow(phone: string | null): DetailRow[] {
  const link = phoneLink(phone);
  return link ? [{ label: "Phone", value: [link] }] : [];
}

/** The address as a link that opens directions, since these emails are read in the truck. */
export function addressLink(address: string): Inline {
  return { text: address, href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}` };
}

export function addressRow(address: string): DetailRow[] {
  const trimmed = address.trim();
  return trimmed ? [{ label: "Where", value: [addressLink(trimmed)] }] : [];
}
