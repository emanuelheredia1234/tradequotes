import "server-only";

/**
 * Calendar files (RFC 5545) for booked appointments, written by hand so the
 * output is exactly what Apple Calendar, Google Calendar and Outlook accept:
 * UTC times, CRLF line endings, escaped text and lines folded at 75 octets.
 */

export interface IcsEvent {
  /** Stable per appointment; calendar apps use it to update or remove their copy. */
  uid: string;
  start: Date;
  end: Date;
  summary: string;
  description: string;
  location: string;
  organizerName: string;
  /** Without an address the organizer line is left out: it must carry a mailto. */
  organizerEmail: string | null;
  url?: string;
  /** Must grow with every change to the appointment, or apps keep the older copy. */
  sequence?: number;
  canceled?: boolean;
  /** Time the file was produced (DTSTAMP). Defaults to the current time. */
  now?: Date;
}

const PRODID = "-//TradeQuotes//Booking//EN";
const CRLF = "\r\n";
const MAX_LINE_OCTETS = 75;
const TAB = 0x09;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const DELETE = 0x7f;

/** 20270105T140000Z */
function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/**
 * Drops what a content line cannot carry: control characters (tab and line
 * breaks are kept for the caller to deal with) and unpaired surrogates, which
 * have no UTF-8 encoding and would corrupt the file.
 */
function printable(value: string): string {
  let out = "";
  for (const char of value.toWellFormed()) {
    const code = char.codePointAt(0) ?? 0;
    const allowedControl = code === TAB || code === LINE_FEED || code === CARRIAGE_RETURN;
    if ((code >= 0x20 && code !== DELETE) || allowedControl) out += char;
  }
  return out;
}

/** For values that must stay on one logical line, such as a UID or a URL. */
function singleLine(value: string): string {
  return printable(value).replace(/[\r\n\t]+/g, " ").trim();
}

/** RFC 5545 section 3.3.11: backslash, semicolon, comma and line breaks are escaped in TEXT values. */
function escapeText(value: string): string {
  return printable(value)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** A parameter value is quoted so it may hold colons, semicolons and commas; it can never hold a double quote. */
function quotedParam(value: string): string {
  return `"${singleLine(value).replace(/"/g, "'")}"`;
}

function utf8Octets(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return code < 0x10000 ? 3 : 4;
}

/**
 * Folds a content line so no physical line exceeds 75 octets. Continuation
 * lines start with one space, which counts towards their 75. The line is
 * walked by code point and measured in UTF-8 octets, so a break never lands
 * inside a multi-byte character.
 */
function fold(line: string): string {
  const parts: string[] = [];
  let current = "";
  let octets = 0;
  for (const char of line) {
    const size = utf8Octets(char);
    if (octets + size > MAX_LINE_OCTETS) {
      parts.push(current);
      current = " ";
      octets = 1;
    }
    current += char;
    octets += size;
  }
  parts.push(current);
  return parts.join(CRLF);
}

function organizerLine(name: string, email: string | null): string | null {
  const address = email === null ? "" : singleLine(email);
  // Anything that is not plainly an address is dropped rather than written into a mailto URI.
  if (!/^[^\s@<>",;:]+@[^\s@<>",;:]+$/.test(address)) return null;
  return `ORGANIZER;CN=${quotedParam(name)}:mailto:${address}`;
}

/**
 * A cancellation must carry a higher SEQUENCE than the event it removes
 * (RFC 5546 section 2.1.4), or Outlook and Apple Calendar keep their copy.
 * The first confirmation is sequence 0 at the least, so a cancel is never
 * written below 1, even when the caller had no revision count to give.
 */
function sequenceNumber(value: number | undefined, canceled: boolean): number {
  const given = typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  return canceled ? Math.max(1, given) : given;
}

function eventLines(event: IcsEvent, producedAt: Date): string[] {
  // Trimmed after unprintable characters are dropped, so a value made only of them counts as empty.
  const optionalText = (name: string, value: string) => {
    const kept = printable(value).trim();
    return kept ? [`${name}:${escapeText(kept)}`] : [];
  };
  const organizer = organizerLine(event.organizerName, event.organizerEmail);
  const url = event.url ? singleLine(event.url).replace(/\s/g, "") : "";
  return [
    "BEGIN:VEVENT",
    `UID:${escapeText(singleLine(event.uid))}`,
    `DTSTAMP:${utcStamp(event.now ?? producedAt)}`,
    `DTSTART:${utcStamp(event.start)}`,
    // DTEND must come after DTSTART (RFC 5545 section 3.8.2.2), compared as written, to the second. Without it the
    // event is the instant at DTSTART, which every calendar app accepts, where a reversed range makes some refuse the file.
    ...(Math.floor(event.end.getTime() / 1000) > Math.floor(event.start.getTime() / 1000) ? [`DTEND:${utcStamp(event.end)}`] : []),
    `SUMMARY:${escapeText(printable(event.summary).trim())}`,
    ...optionalText("DESCRIPTION", event.description),
    ...optionalText("LOCATION", event.location),
    ...(organizer ? [organizer] : []),
    ...(url ? [`URL:${url}`] : []),
    `SEQUENCE:${sequenceNumber(event.sequence, event.canceled === true)}`,
    `STATUS:${event.canceled ? "CANCELLED" : "CONFIRMED"}`,
    // A canceled visit must not keep the time marked busy in apps that still list it.
    `TRANSP:${event.canceled ? "TRANSPARENT" : "OPAQUE"}`,
    "END:VEVENT",
  ];
}

function calendar(method: "PUBLISH" | "CANCEL", calendarProperties: string[], events: IcsEvent[]): string {
  const producedAt = new Date();
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${PRODID}`,
    "CALSCALE:GREGORIAN",
    `METHOD:${method}`,
    ...calendarProperties,
    ...events.flatMap((event) => eventLines(event, producedAt)),
    "END:VCALENDAR",
  ];
  return lines.map(fold).join(CRLF) + CRLF;
}

/**
 * One appointment as an `.ics` attachment. A canceled appointment is sent as
 * METHOD:CANCEL with the same UID and a higher SEQUENCE, which makes calendar
 * apps remove the entry they added from the confirmation.
 */
export function bookingIcs(input: IcsEvent): string {
  return calendar(input.canceled ? "CANCEL" : "PUBLISH", [], [input]);
}

/**
 * A calendar the contractor subscribes to by URL. Canceled appointments can
 * be included with `canceled: true`: subscribers then see them struck out
 * instead of silently disappearing.
 */
export function calendarFeed(name: string, events: IcsEvent[]): string {
  const title = escapeText(singleLine(name));
  // NAME is the standard property (RFC 7986); Google Calendar and Outlook still read only X-WR-CALNAME.
  return calendar("PUBLISH", [`NAME:${title}`, `X-WR-CALNAME:${title}`], events);
}

/** "Add to Google Calendar" link, for mail clients and in-app browsers that cannot open an `.ics` file. */
export function googleCalendarUrl(input: { start: Date; end: Date; title: string; details: string; location: string }): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: input.title,
    dates: `${utcStamp(input.start)}/${utcStamp(input.end)}`,
    details: input.details,
    location: input.location,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
