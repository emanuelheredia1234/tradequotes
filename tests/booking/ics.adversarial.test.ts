import { describe, expect, it } from "vitest";
import { bookingIcs, calendarFeed, type IcsEvent } from "@/server/booking/ics";

/**
 * Review tests for the calendar writer: random text against the RFC 5545
 * wire rules, and the cancellation rules of RFC 5546 that decide whether a
 * calendar app actually removes the visit.
 */

const CRLF = "\r\n";

function event(overrides: Partial<IcsEvent> = {}): IcsEvent {
  return {
    uid: "bkg_9@tradequotes",
    start: new Date("2027-03-14T13:00:00.000Z"),
    end: new Date("2027-03-14T15:00:00.000Z"),
    summary: "On-site visit: Cedar & Stone",
    description: "Kitchen remodel",
    location: "1 Main St",
    organizerName: "Cedar & Stone",
    organizerEmail: "office@cedar.example",
    now: new Date("2027-03-01T00:00:00.000Z"),
    ...overrides,
  };
}

/** Deterministic generator (xorshift32), so a failure names a seed that replays it. */
function seeded(seed: number): () => number {
  let state = seed | 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4_294_967_296;
  };
}

// Pieces chosen to land every awkward thing on a fold: escapes, multi-byte characters,
// surrogate pairs, emoji joined by zero-width joiners, combining marks and raw line breaks.
const PIECES = ["a", " ", "\\", ";", ",", ":", '"', "\n", "\r\n", "\r", "\t", "é", "€", "日本", "😀", "👩‍🔧", "é", "\u0007", "\u007f", "\u0085", "\ud83d"];

function randomText(random: () => number, length: number): string {
  let text = "";
  for (let i = 0; i < length; i++) text += PIECES[Math.floor(random() * PIECES.length)];
  return text;
}

/** What the writer is expected to keep of a text value: line breaks as LF, other controls and lone surrogates dropped or replaced. */
function expectedText(raw: string): string {
  return raw
    .toWellFormed()
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\r\n|\r/g, "\n")
    .trim();
}

function unfold(ics: string): string[] {
  return ics.replace(/\r\n[ \t]/g, "").split(CRLF).filter((line) => line !== "");
}

function unescapeText(value: string): string {
  return value.replace(/\\([\\;,nN])/g, (_match, char: string) => (char === "n" || char === "N" ? "\n" : char));
}

function property(ics: string, name: string): string | undefined {
  const line = unfold(ics).find((entry) => entry.startsWith(`${name}:`) || entry.startsWith(`${name};`));
  return line?.slice(line.indexOf(":") + 1);
}

/** Every rule of the wire format that a single file can be checked against. */
function expectValidWireFormat(ics: string, context: string): void {
  expect(ics.isWellFormed(), context).toBe(true);
  expect(ics.endsWith(CRLF), context).toBe(true);
  const bytes = Buffer.from(ics, "utf8");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let lineStart = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x0a) expect(bytes[i - 1], `${context}: bare line feed`).toBe(0x0d);
    if (bytes[i] === 0x0d) expect(bytes[i + 1], `${context}: bare carriage return`).toBe(0x0a);
    if (bytes[i] !== 0x0d) continue;
    const line = bytes.subarray(lineStart, i);
    expect(line.length, context).toBeLessThanOrEqual(75);
    // A line that starts or ends inside a character does not decode on its own.
    expect(() => decoder.decode(line), context).not.toThrow();
    // Controls other than tab never appear inside a line (RFC 5545 section 3.1, CONTROL).
    expect(/[\u0000-\u0008\u000a-\u001f\u007f]/.test(decoder.decode(line)), context).toBe(false);
    lineStart = i + 2;
  }
  for (const line of unfold(ics)) expect(line, context).toMatch(/^[A-Z-]+[;:]/);
}

describe("random text", () => {
  it("always produces a valid file whose text values read back as written", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const random = seeded(seed);
      const summary = randomText(random, 1 + Math.floor(random() * 90));
      const description = randomText(random, 1 + Math.floor(random() * 200));
      const location = randomText(random, 1 + Math.floor(random() * 60));
      const ics = bookingIcs(event({ summary, description, location, organizerName: randomText(random, 40), uid: `bkg_${seed}${randomText(random, 10)}` }));
      const context = `seed ${seed}`;
      expectValidWireFormat(ics, context);
      expect(unescapeText(property(ics, "SUMMARY") ?? ""), context).toBe(expectedText(summary));
      const keptDescription = expectedText(description);
      expect(keptDescription ? unescapeText(property(ics, "DESCRIPTION") ?? "") : property(ics, "DESCRIPTION"), context).toBe(keptDescription || undefined);
    }
  });

  it("keeps a feed of many events valid as a whole", () => {
    const random = seeded(77);
    const events = Array.from({ length: 40 }, (_, index) => event({ uid: `bkg_${index}`, description: randomText(random, 150), canceled: index % 5 === 0 }));
    const ics = calendarFeed(randomText(random, 120), events);
    expectValidWireFormat(ics, "feed");
    expect(unfold(ics).filter((line) => line === "BEGIN:VEVENT")).toHaveLength(40);
    expect(unfold(ics).filter((line) => line === "STATUS:CANCELLED")).toHaveLength(8);
  });
});

describe("required properties", () => {
  it("every event has UID, DTSTAMP and DTSTART, and the calendar VERSION and PRODID", () => {
    const ics = bookingIcs(event({ description: "", location: "", organizerEmail: null }));
    for (const name of ["VERSION", "PRODID", "UID", "DTSTAMP", "DTSTART"]) expect(property(ics, name), name).toBeDefined();
  });

  it("never writes a DTEND that does not follow DTSTART", () => {
    const start = new Date("2027-03-14T13:00:00.000Z");
    for (const end of [start, new Date(start.getTime() - 3_600_000), new Date(start.getTime() + 999)]) {
      const ics = bookingIcs(event({ start, end }));
      const written = property(ics, "DTEND");
      // Within the same second the stamps would be equal, which is as invalid as reversed.
      expect(written === undefined || written > (property(ics, "DTSTART") ?? ""), end.toISOString()).toBe(true);
      expectValidWireFormat(ics, end.toISOString());
    }
  });
});

describe("cancellation", () => {
  it("is METHOD:CANCEL with STATUS:CANCELLED, and its SEQUENCE is above the confirmation's even when none is given", () => {
    const confirmed = Number(property(bookingIcs(event()), "SEQUENCE"));
    for (const sequence of [undefined, 0, -1, Number.NaN]) {
      const ics = bookingIcs(event({ canceled: true, sequence }));
      expect(property(ics, "METHOD")).toBe("CANCEL");
      expect(property(ics, "STATUS")).toBe("CANCELLED");
      expect(Number(property(ics, "SEQUENCE")), String(sequence)).toBeGreaterThan(confirmed);
    }
    expect(property(bookingIcs(event({ canceled: true, sequence: 12 })), "SEQUENCE")).toBe("12");
  });

  it("a confirmation never says CANCEL or CANCELLED", () => {
    for (const canceled of [false, undefined]) {
      const ics = bookingIcs(event({ canceled }));
      expect(property(ics, "METHOD")).toBe("PUBLISH");
      expect(property(ics, "STATUS")).toBe("CONFIRMED");
    }
  });
});
