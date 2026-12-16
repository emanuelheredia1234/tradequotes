/** Formatting helpers shared by pages, emails and the ad renderer. No Node APIs. */

const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

/** "$4,800". Whole dollars unless `cents` is set. */
export function formatMoney(cents: number, opts: { cents?: boolean } = {}): string {
  return (opts.cents ? usd2 : usd0).format(cents / 100);
}

/** "$4,800 – $7,200", or a single figure when both ends are equal. */
export function formatRange(lowCents: number, highCents: number): string {
  if (lowCents === highCents) return formatMoney(lowCents);
  return `${formatMoney(lowCents)} – ${formatMoney(highCents)}`;
}

/**
 * Rounds an estimate range to honest, unfussy figures: to $50 below $2,000 and
 * to $100 above. The low end rounds down and the high end up so the range
 * never promises more precision than the inputs have.
 */
export function roundRange(lowCents: number, highCents: number): { lowCents: number; highCents: number } {
  const step = (v: number) => (v < 200_000 ? 5_000 : 10_000);
  let low = Math.max(0, Math.floor(lowCents / step(lowCents)) * step(lowCents));
  let high = Math.ceil(highCents / step(highCents)) * step(highCents);
  if (low === 0 && lowCents > 0) low = Math.max(2_500, Math.round(lowCents / 500) * 500);
  if (high < low) high = low;
  return { lowCents: low, highCents: high };
}

export function dollarsToCents(dollars: number): number {
  return Math.round(dollars * 100);
}

/** Digits only, with a leading country code dropped for US numbers. */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let digits = input.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

/** "(512) 555-0142" for 10-digit numbers; other lengths are returned as typed. */
export function formatPhone(input: string | null | undefined): string {
  const digits = normalizePhone(input);
  if (!digits) return input?.trim() ?? "";
  if (digits.length === 10) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  return input?.trim() ?? digits;
}

export function telHref(input: string | null | undefined): string | null {
  const digits = normalizePhone(input);
  if (!digits) return null;
  return `tel:${digits.length === 10 ? "+1" : "+"}${digits}`;
}

/** URL-safe handle: "Summit Ridge Roofing & Exteriors, LLC" → "summit-ridge-roofing-exteriors". */
export function slugify(input: string, maxLength = 40): string {
  const base = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\b(llc|inc|co|corp|ltd|company)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base.slice(0, maxLength).replace(/-+$/g, "") || "business";
}

export function firstName(fullName: string | null | undefined): string {
  const first = (fullName ?? "").trim().split(/\s+/)[0] ?? "";
  return first ? first[0].toUpperCase() + first.slice(1) : "";
}

export function plural(count: number, singular: string, pluralForm?: string): string {
  return `${count} ${count === 1 ? singular : (pluralForm ?? singular + "s")}`;
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!-]+$/, "") + "…";
}

/** "Tue, Jan 5" in the given IANA time zone. */
export function formatDay(date: Date, timeZone: string, opts: { year?: boolean; long?: boolean } = {}): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: opts.long ? "long" : "short",
    month: opts.long ? "long" : "short",
    day: "numeric",
    ...(opts.year ? { year: "numeric" } : {}),
  }).format(date);
}

/** "9 am" or "9:30 am" in the given time zone. */
export function formatClock(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const minute = get("minute");
  return `${get("hour")}${minute === "00" ? "" : ":" + minute} ${get("dayPeriod").toLowerCase()}`;
}

/** "Tue, Jan 5 · 9–11 am" for an arrival window. */
export function formatWindow(start: Date, end: Date, timeZone: string): { day: string; time: string; full: string } {
  const day = formatDay(start, timeZone);
  const a = formatClock(start, timeZone);
  const b = formatClock(end, timeZone);
  const samePeriod = a.slice(-2) === b.slice(-2);
  const time = samePeriod ? `${a.slice(0, -3)}–${b}` : `${a} – ${b}`;
  return { day, time, full: `${day} · ${time}` };
}

/** "Jan 5, 2027" in the given time zone. */
export function formatDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric" }).format(date);
}

/** "3 minutes ago", "2 days ago", for dashboard timestamps. */
export function timeAgo(date: Date, now: Date = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 45) return "just now";
  const table: [number, string][] = [
    [60, "minute"],
    [3600, "hour"],
    [86400, "day"],
    [604800, "week"],
    [2629800, "month"],
    [31557600, "year"],
  ];
  for (let i = table.length - 1; i >= 0; i--) {
    const [size, unit] = table[i];
    if (seconds >= size) {
      const n = Math.max(1, Math.round(seconds / size));
      return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
    }
  }
  return "just now";
}

/** One-line postal address from its parts, skipping blanks. */
export function formatAddress(parts: { addressLine?: string | null; city?: string | null; region?: string | null; postalCode?: string | null }): string {
  const cityLine = [parts.city, [parts.region, parts.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [parts.addressLine, cityLine].filter(Boolean).join(", ");
}
