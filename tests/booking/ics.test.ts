import { describe, expect, it } from "vitest";
import { bookingIcs, calendarFeed, googleCalendarUrl, type IcsEvent } from "@/server/booking/ics";

const CRLF = "\r\n";

function event(overrides: Partial<IcsEvent> = {}): IcsEvent {
  return {
    uid: "bkg_123@tradequotes",
    start: new Date("2027-01-05T14:00:00.000Z"),
    end: new Date("2027-01-05T16:00:00.000Z"),
    summary: "Free on-site visit: Summit Ridge Roofing",
    description: "Free on-site visit for Roof Replacement",
    location: "12 Oak St, Austin, TX 78701",
    organizerName: "Summit Ridge Roofing",
    organizerEmail: "office@summitridge.example",
    now: new Date("2027-01-02T09:30:15.000Z"),
    ...overrides,
  };
}

// ───────────────────────────── A small reader, independent of the writer ─────────────────────────────

/** Physical lines as transmitted. A valid file ends with CRLF, so the last piece is empty. */
function physicalLines(ics: string): string[] {
  const lines = ics.split(CRLF);
  expect(lines.pop()).toBe("");
  return lines;
}

/** RFC 5545 unfolding: a line break followed by one space or tab is removed. */
function unfold(ics: string): string[] {
  return ics.replace(/\r\n[ \t]/g, "").split(CRLF).filter((line) => line !== "");
}

function unescapeText(value: string): string {
  return value.replace(/\\([\\;,nN])/g, (_match, char: string) => (char === "n" || char === "N" ? "\n" : char));
}

interface Property {
  name: string;
  params: string;
  value: string;
}

const CONTENT_LINE = /^([A-Za-z0-9-]+)((?:;[A-Za-z0-9-]+=(?:"[^"]*"|[^;:"]*))*):(.*)$/;

function parseLine(line: string): Property {
  const match = CONTENT_LINE.exec(line);
  if (!match) throw new Error(`not a content line: ${line}`);
  return { name: match[1], params: match[2], value: match[3] };
}

type Component = Map<string, Property>;

function parseCalendar(ics: string): { calendar: Component; events: Component[] } {
  const calendar: Component = new Map();
  const events: Component[] = [];
  let current: Component | null = null;
  const lines = unfold(ics).map(parseLine);
  expect(lines[0]).toMatchObject({ name: "BEGIN", value: "VCALENDAR" });
  expect(lines[lines.length - 1]).toMatchObject({ name: "END", value: "VCALENDAR" });
  for (const property of lines.slice(1, -1)) {
    if (property.name === "BEGIN" && property.value === "VEVENT") {
      expect(current).toBeNull();
      current = new Map();
    } else if (property.name === "END" && property.value === "VEVENT") {
      if (!current) throw new Error("END:VEVENT without BEGIN");
      events.push(current);
      current = null;
    } else {
      const target = current ?? calendar;
      // None of the properties written here may repeat within a component.
      expect(target.has(property.name), `duplicate ${property.name}`).toBe(false);
      target.set(property.name, property);
    }
  }
  expect(current).toBeNull();
  return { calendar, events };
}

const text = (component: Component, name: string) => {
  const property = component.get(name);
  return property === undefined ? undefined : unescapeText(property.value);
};

const octets = (line: string) => Buffer.byteLength(line, "utf8");

// ───────────────────────────── bookingIcs ─────────────────────────────

describe("bookingIcs", () => {
  it("writes a complete calendar with one confirmed event", () => {
    const ics = bookingIcs(event({ url: "https://app.example/b/tok_abc", sequence: 0 }));
    expect(unfold(ics)).toEqual([
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//TradeQuotes//Booking//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "BEGIN:VEVENT",
      "UID:bkg_123@tradequotes",
      "DTSTAMP:20270102T093015Z",
      "DTSTART:20270105T140000Z",
      "DTEND:20270105T160000Z",
      "SUMMARY:Free on-site visit: Summit Ridge Roofing",
      "DESCRIPTION:Free on-site visit for Roof Replacement",
      "LOCATION:12 Oak St\\, Austin\\, TX 78701",
      'ORGANIZER;CN="Summit Ridge Roofing":mailto:office@summitridge.example',
      "URL:https://app.example/b/tok_abc",
      "SEQUENCE:0",
      "STATUS:CONFIRMED",
      "TRANSP:OPAQUE",
      "END:VEVENT",
      "END:VCALENDAR",
    ]);
  });

  it("ends every line with CRLF and contains no bare line feed or carriage return", () => {
    const ics = bookingIcs(event({ description: "Line one\nLine two\r\nLine three\rLine four" }));
    expect(ics.endsWith(CRLF)).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(text(parseCalendar(ics).events[0], "DESCRIPTION")).toBe("Line one\nLine two\nLine three\nLine four");
  });

  it("writes times in UTC whatever the server's own zone, dropping milliseconds", () => {
    const ics = bookingIcs(event({ start: new Date("2027-07-04T23:30:00.999-10:00"), end: new Date("2027-07-05T01:30:00-10:00") }));
    const parsed = parseCalendar(ics).events[0];
    expect(parsed.get("DTSTART")?.value).toBe("20270705T093000Z");
    expect(parsed.get("DTEND")?.value).toBe("20270705T113000Z");
  });

  it("stamps the file with the current time when none is given", () => {
    const before = Date.now();
    const stamp = parseCalendar(bookingIcs(event({ now: undefined }))).events[0].get("DTSTAMP")?.value ?? "";
    expect(stamp).toMatch(/^\d{8}T\d{6}Z$/);
    const [, y, mo, d, h, mi, s] = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(stamp) ?? [];
    const stamped = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
    expect(stamped).toBeGreaterThanOrEqual(before - 1000);
    expect(stamped).toBeLessThanOrEqual(Date.now());
  });

  it("writes a cancellation that calendar apps match to the original event", () => {
    const confirmed = parseCalendar(bookingIcs(event({ sequence: 0 })));
    const canceled = parseCalendar(bookingIcs(event({ sequence: 4, canceled: true })));
    expect(canceled.calendar.get("METHOD")?.value).toBe("CANCEL");
    const cancellation = canceled.events[0];
    expect(cancellation.get("STATUS")?.value).toBe("CANCELLED");
    expect(cancellation.get("TRANSP")?.value).toBe("TRANSPARENT");
    expect(cancellation.get("UID")?.value).toBe(confirmed.events[0].get("UID")?.value);
    expect(Number(cancellation.get("SEQUENCE")?.value)).toBeGreaterThan(Number(confirmed.events[0].get("SEQUENCE")?.value));
    for (const name of ["DTSTART", "DTEND", "SUMMARY", "ORGANIZER"]) expect(cancellation.get(name)).toEqual(confirmed.events[0].get(name));
  });

  const sequences: [number | undefined, string][] = [[undefined, "0"], [0, "0"], [7, "7"], [86_400, "86400"], [2.9, "2"], [-3, "0"], [Number.NaN, "0"], [Number.POSITIVE_INFINITY, "0"]];

  it.each(sequences)("writes sequence %s as %s", (sequence, expected) => {
    expect(parseCalendar(bookingIcs(event({ sequence }))).events[0].get("SEQUENCE")?.value).toBe(expected);
  });

  describe("text escaping", () => {
    const cases: { name: string; raw: string; escaped: string }[] = [
      { name: "comma", raw: "Kitchen, bath", escaped: "Kitchen\\, bath" },
      { name: "semicolon", raw: "Kitchen; bath", escaped: "Kitchen\\; bath" },
      { name: "backslash", raw: "C:\\jobs\\roof", escaped: "C:\\\\jobs\\\\roof" },
      { name: "line feed", raw: "one\ntwo", escaped: "one\\ntwo" },
      { name: "carriage return and line feed", raw: "one\r\ntwo", escaped: "one\\ntwo" },
      { name: "a backslash before an n stays a backslash", raw: "a\\nb", escaped: "a\\\\nb" },
      { name: "everything at once", raw: "a\\b;c,d\ne", escaped: "a\\\\b\\;c\\,d\\ne" },
      { name: "colons and quotes need no escaping", raw: 'Gate code: "4321"', escaped: 'Gate code: "4321"' },
      { name: "control characters are dropped", raw: "bell\u0007 null\u0000 escape\u001b delete\u007f", escaped: "bell null escape delete" },
    ];

    it.each(cases)("$name", ({ raw, escaped }) => {
      const ics = bookingIcs(event({ description: raw }));
      expect(unfold(ics)).toContain(`DESCRIPTION:${escaped}`);
    });

    it("applies to summary, location and uid as well, and reads back unchanged", () => {
      const tricky = "Fence; gate, posts \\ rails";
      const parsed = parseCalendar(bookingIcs(event({ summary: tricky, location: tricky, uid: "a,b;c" }))).events[0];
      expect(parsed.get("SUMMARY")?.value).toBe("Fence\\; gate\\, posts \\\\ rails");
      expect(text(parsed, "SUMMARY")).toBe(tricky);
      expect(text(parsed, "LOCATION")).toBe(tricky);
      expect(text(parsed, "UID")).toBe("a,b;c");
    });

    it("cannot be used to inject a property through a line break", () => {
      const hostile = "Visit\r\nATTENDEE:mailto:evil@example.com\nSTATUS:CANCELLED";
      const ics = bookingIcs(event({ summary: hostile, description: hostile, location: hostile, uid: hostile, organizerName: hostile, url: `https://x.example/${hostile}` }));
      const parsed = parseCalendar(ics);
      expect(parsed.events).toHaveLength(1);
      expect(parsed.events[0].has("ATTENDEE")).toBe(false);
      expect(parsed.events[0].get("STATUS")?.value).toBe("CONFIRMED");
      expect(text(parsed.events[0], "SUMMARY")).toBe("Visit\nATTENDEE:mailto:evil@example.com\nSTATUS:CANCELLED");
    });
  });

  describe("optional properties", () => {
    it("leaves out an empty description, location and url", () => {
      const parsed = parseCalendar(bookingIcs(event({ description: "  ", location: "", url: "" }))).events[0];
      expect([...parsed.keys()]).toEqual(["UID", "DTSTAMP", "DTSTART", "DTEND", "SUMMARY", "ORGANIZER", "SEQUENCE", "STATUS", "TRANSP"]);
    });

    it("leaves out the organizer when there is no usable email address", () => {
      for (const organizerEmail of [null, "", "not-an-address", "a@b.example\r\nATTENDEE:mailto:x@y.example", "two words@b.example", "a@b.example,c@d.example"]) {
        const parsed = parseCalendar(bookingIcs(event({ organizerEmail }))).events[0];
        expect(parsed.has("ORGANIZER"), String(organizerEmail)).toBe(false);
        expect(parsed.has("ATTENDEE")).toBe(false);
      }
    });

    it("quotes the organizer name so punctuation in a business name is safe", () => {
      const parsed = parseCalendar(bookingIcs(event({ organizerName: 'Smith & Sons: "Roofing"; Siding, LLC', organizerEmail: " jobs@smith.example " }))).events[0];
      expect(parsed.get("ORGANIZER")).toEqual({ name: "ORGANIZER", params: ";CN=\"Smith & Sons: 'Roofing'; Siding, LLC\"", value: "mailto:jobs@smith.example" });
      const apostrophe = parseCalendar(bookingIcs(event({ organizerEmail: "o'brien@obrien-plumbing.example" }))).events[0];
      expect(apostrophe.get("ORGANIZER")?.value).toBe("mailto:o'brien@obrien-plumbing.example");
    });
  });

  describe("line folding", () => {
    const long = "Customer asked for a quote on replacing the back fence, 180 linear feet of cedar, plus two gates and removal of the old chain link. ".repeat(4).trim();

    it("leaves a line of exactly 75 octets alone and folds one of 76", () => {
      const prefix = "DESCRIPTION:".length;
      const fits = bookingIcs(event({ description: "x".repeat(75 - prefix) }));
      expect(physicalLines(fits)).toContain("DESCRIPTION:" + "x".repeat(75 - prefix));
      const folded = physicalLines(bookingIcs(event({ description: "x".repeat(76 - prefix) })));
      const at = folded.indexOf("DESCRIPTION:" + "x".repeat(75 - prefix));
      expect(at).toBeGreaterThan(-1);
      expect(folded[at + 1]).toBe(" x");
    });

    it("folds long lines to at most 75 octets, continuation lines starting with one space", () => {
      const ics = bookingIcs(event({ description: long, summary: long, location: long, url: `https://app.example/b/${"t".repeat(120)}` }));
      const lines = physicalLines(ics);
      expect(lines.some((line) => line.startsWith(" "))).toBe(true);
      for (const line of lines) expect(octets(line)).toBeLessThanOrEqual(75);
      // Reading back the exact text below shows each fold added one space and nothing else.
      const parsed = parseCalendar(ics).events[0];
      expect(text(parsed, "DESCRIPTION")).toBe(long);
      expect(text(parsed, "SUMMARY")).toBe(long);
      expect(text(parsed, "LOCATION")).toBe(long);
      expect(parsed.get("URL")?.value).toBe(`https://app.example/b/${"t".repeat(120)}`);
    });

    it("fills each folded line as far as the limit allows", () => {
      const lines = physicalLines(bookingIcs(event({ description: "y".repeat(400) })));
      const first = lines.findIndex((line) => line.startsWith("DESCRIPTION:"));
      const next = lines.findIndex((line, index) => index > first && !line.startsWith(" "));
      const continuation = lines.slice(first + 1, next);
      // 412 octets in all: a full first line, then one space plus 74 octets of content per line.
      expect(octets(lines[first])).toBe(75);
      expect(continuation.map(octets)).toEqual([75, 75, 75, 75, 42]);
    });

    // 2, 3 and 4 octet characters; the emoji is a surrogate pair in JavaScript strings.
    const multibyte = ["é", "€", "😀", "né€😀", "日本語のメモ"];

    it.each(multibyte)("never splits a multi-byte character when folding text made of %s", (unit) => {
      // Shifting the text one octet at a time puts every byte of a character against the fold in turn.
      for (let shift = 0; shift < 12; shift++) {
        const description = "a".repeat(shift) + unit.repeat(60);
        const ics = bookingIcs(event({ description }));
        const bytes = Buffer.from(ics, "utf8");
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let lineStart = 0;
        for (let i = 0; i + 1 < bytes.length; i++) {
          if (bytes[i] !== 0x0d || bytes[i + 1] !== 0x0a) continue;
          const line = bytes.subarray(lineStart, i);
          expect(line.length).toBeLessThanOrEqual(75);
          // Throws if a line starts or ends in the middle of a character.
          expect(() => decoder.decode(line)).not.toThrow();
          lineStart = i + 2;
        }
        for (const line of physicalLines(ics)) expect(line.isWellFormed()).toBe(true);
        expect(ics).not.toContain("\ufffd");
        expect(text(parseCalendar(ics).events[0], "DESCRIPTION")).toBe(description);
      }
    });

    it("replaces an unpaired surrogate instead of writing invalid UTF-8", () => {
      const ics = bookingIcs(event({ description: "broken \ud83d emoji" }));
      expect(ics.isWellFormed()).toBe(true);
      expect(text(parseCalendar(ics).events[0], "DESCRIPTION")).toBe("broken \ufffd emoji");
    });
  });
});

// ───────────────────────────── calendarFeed ─────────────────────────────

describe("calendarFeed", () => {
  const events: IcsEvent[] = [
    event({ uid: "bkg_1@tradequotes", summary: "Free on-site visit: Müller & Söhne Dachdecker", description: "Customer: Zoë Brontë\nPhone: (512) 555-0142\nNote: gate code 4321; dog in yard, please knock", location: "12 Oak St, Austin, TX 78701" }),
    event({
      uid: "bkg_2@tradequotes",
      start: new Date("2027-01-06T15:00:00.000Z"),
      end: new Date("2027-01-06T17:00:00.000Z"),
      summary: "Service appointment: Summit Ridge Roofing",
      description: `Note: ${"the customer would like the crew to park on the street, not the driveway 🚚. ".repeat(6)}`.trim(),
      location: "4 Elm Ct; Unit B, Round Rock, TX",
      sequence: 3,
    }),
    event({ uid: "bkg_3@tradequotes", start: new Date("2027-01-07T19:00:00.000Z"), end: new Date("2027-01-07T21:00:00.000Z"), description: "", location: "C:\\path, with; everything\\n", canceled: true, sequence: 9 }),
    event({ uid: "bkg_4@tradequotes", start: new Date("2027-03-14T06:30:00.000Z"), end: new Date("2027-03-14T07:30:00.000Z"), organizerEmail: null }),
  ];

  it("reads back with every event intact", () => {
    const ics = calendarFeed("Summit Ridge Roofing: booked visits", events);
    const parsed = parseCalendar(ics);
    expect(parsed.events).toHaveLength(events.length);
    parsed.events.forEach((component, index) => {
      const source = events[index];
      expect(text(component, "UID")).toBe(source.uid);
      expect(text(component, "SUMMARY")).toBe(source.summary);
      expect(text(component, "DESCRIPTION")).toBe(source.description || undefined);
      expect(text(component, "LOCATION")).toBe(source.location);
      expect(component.get("DTSTART")?.value).toBe(source.start.toISOString().replace(/[-:]|\.000/g, ""));
      expect(component.get("DTEND")?.value).toBe(source.end.toISOString().replace(/[-:]|\.000/g, ""));
      expect(component.get("DTSTAMP")?.value).toBe("20270102T093015Z");
      expect(component.get("SEQUENCE")?.value).toBe(String(source.sequence ?? 0));
      expect(component.get("STATUS")?.value).toBe(source.canceled ? "CANCELLED" : "CONFIRMED");
      expect(component.has("ORGANIZER")).toBe(source.organizerEmail !== null);
    });
  });

  it("is a published calendar with a name, even when one event is canceled", () => {
    const { calendar } = parseCalendar(calendarFeed("Smith, Jones; Sons", events));
    expect([...calendar.keys()]).toEqual(["VERSION", "PRODID", "CALSCALE", "METHOD", "NAME", "X-WR-CALNAME"]);
    expect(calendar.get("VERSION")?.value).toBe("2.0");
    expect(calendar.get("METHOD")?.value).toBe("PUBLISH");
    expect(text(calendar, "NAME")).toBe("Smith, Jones; Sons");
    expect(text(calendar, "X-WR-CALNAME")).toBe("Smith, Jones; Sons");
  });

  it("keeps the wire format valid for the whole feed", () => {
    const ics = calendarFeed("Feed\r\nX-INJECTED:1", events);
    expect(ics.endsWith(CRLF)).toBe(true);
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    for (const line of physicalLines(ics)) expect(octets(line)).toBeLessThanOrEqual(75);
    const parsed = parseCalendar(ics);
    expect(parsed.calendar.has("X-INJECTED")).toBe(false);
    expect(text(parsed.calendar, "NAME")).toBe("Feed X-INJECTED:1");
    expect(ics.match(/BEGIN:VEVENT\r\n/g)).toHaveLength(events.length);
    expect(ics.match(/END:VEVENT\r\n/g)).toHaveLength(events.length);
  });

  it("gives every event of one feed the same stamp when none is supplied", () => {
    const unstamped = events.map((source) => ({ ...source, now: undefined }));
    const stamps = parseCalendar(calendarFeed("Feed", unstamped)).events.map((component) => component.get("DTSTAMP")?.value);
    expect(new Set(stamps).size).toBe(1);
  });

  it("is still a well-formed calendar with no events", () => {
    const parsed = parseCalendar(calendarFeed("Empty", []));
    expect(parsed.events).toEqual([]);
    expect(text(parsed.calendar, "NAME")).toBe("Empty");
  });
});

// ───────────────────────────── googleCalendarUrl ─────────────────────────────

describe("googleCalendarUrl", () => {
  const details = "Free on-site visit for Roof Replacement\nCustomer: Zoë & Sam\nManage: https://app.example/b/tok?x=1&y=2#top";
  const link = googleCalendarUrl({
    start: new Date("2027-01-05T14:00:00.000Z"),
    end: new Date("2027-01-05T16:00:00.000Z"),
    title: "Free on-site visit: Smith & Sons Roofing",
    details,
    location: "12 Oak St, Austin, TX 78701 #4",
  });

  it("points at Google Calendar's event template", () => {
    const url = new URL(link);
    expect(url.origin + url.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(url.searchParams.get("action")).toBe("TEMPLATE");
    expect(url.hash).toBe("");
  });

  it("carries the window in UTC and the text unchanged through URL encoding", () => {
    const params = new URL(link).searchParams;
    expect(params.get("dates")).toBe("20270105T140000Z/20270105T160000Z");
    expect(params.get("text")).toBe("Free on-site visit: Smith & Sons Roofing");
    expect(params.get("details")).toBe(details);
    expect(params.get("location")).toBe("12 Oak St, Austin, TX 78701 #4");
    expect([...params.keys()]).toEqual(["action", "text", "dates", "details", "location"]);
  });

  it("contains only characters that survive an email client", () => {
    expect(link).toMatch(/^[A-Za-z0-9\-._~:/?&=%+*]+$/);
  });
});
