import "server-only";
import { esc, escMultiline, isWebUrl, safeHref, safeSrc } from "./html";

/**
 * Emails are described once as a list of blocks and rendered twice, to HTML and
 * to plain text. Templates never write markup, so the two parts cannot drift
 * apart and every user-supplied string is escaped in exactly one place.
 */

/** A run of text, optionally bold or linked. */
export type Inline = string | { text: string; href?: string; bold?: boolean };
export type Rich = Inline | Inline[];

export interface ButtonSpec {
  label: string;
  url: string;
}

export type Block =
  /** The one-sentence point of the email. */
  | { kind: "title"; text: string }
  | { kind: "heading"; text: string }
  /** A paragraph. Line breaks in plain strings are kept. */
  | { kind: "text"; content: Rich; tone?: "body" | "muted" }
  /** The estimate figure in large type with the status line right under it. */
  | { kind: "price"; label: string; amount: string; note: string }
  | { kind: "list"; items: string[]; marker: "check" | "dot" | "number" }
  /** receipt: question left, answer right. details: narrow label column, for who / when / where. */
  | { kind: "rows"; layout: "receipt" | "details"; rows: { label: string; value: Rich }[] }
  /** Compact price comparison (good / better / best). */
  | { kind: "options"; rows: { label: string; amount: string; tag: string | null }[] }
  | ({ kind: "button"; style: "primary" | "secondary" } & ButtonSpec)
  | { kind: "callout"; tone: "urgent" | "notice"; title: string; body: Rich; action?: ButtonSpec }
  | { kind: "quote"; text: string; attribution: string; rating: number }
  | { kind: "image"; url: string; alt: string }
  | { kind: "divider" };

/** Colours derived from the sender's brand, already checked for contrast. */
export interface Theme {
  /** Strip across the top of the card. */
  bar: string;
  /** Primary button fill and its text colour. */
  primary: string;
  onPrimary: string;
  /** Brand colour that is readable as text on white: links, outline buttons, check marks. */
  accent: string;
  /** Headings and figures. */
  ink: string;
  /** Very light brand tint behind the price. */
  tint: string;
}

export const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
/** Width of the content column inside the 600 px card. */
export const CONTENT_WIDTH = 552;

export const PALETTE = {
  text: "#27303f",
  muted: "#5b6676",
  line: "#e4e7ec",
  soft: "#f5f6f8",
  card: "#ffffff",
  page: "#f1f3f6",
  urgentBg: "#fdeceb",
  urgentLine: "#f1c0bb",
  urgentInk: "#7a1a14",
  urgentFill: "#b42318",
  star: "#b7791f",
} as const;

const TABLE = 'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';

/**
 * Lets an unbroken run (a long email address, a URL a customer pasted) wrap
 * instead of pushing the card wider than a phone screen. `anywhere` also
 * shrinks the min-content width table cells are sized by; `break-word` is the
 * spelling older WebKit mail clients understand.
 */
const WRAP = "overflow-wrap:anywhere;word-break:break-word;";

function parts(content: Rich): Inline[] {
  return Array.isArray(content) ? content : [content];
}

// ───────────────────────────── HTML ─────────────────────────────

function inlineHtml(part: Inline, theme: Theme): string {
  if (typeof part === "string") return escMultiline(part);
  const text = esc(part.text);
  if (part.href) {
    // A phone number broken over two lines is hard to read and to tap.
    const wrap = /^tel:/i.test(part.href) ? "white-space:nowrap;" : "";
    return `<a href="${safeHref(part.href)}" target="_blank" class="tq-link" style="color:${theme.accent};font-weight:600;text-decoration:underline;${wrap || WRAP}">${text}</a>`;
  }
  return part.bold ? `<strong class="tq-ink" style="color:${theme.ink};font-weight:700;">${text}</strong>` : text;
}

export function richHtml(content: Rich, theme: Theme): string {
  return parts(content)
    .map((part) => inlineHtml(part, theme))
    .join("");
}

function paragraph(html: string, style: string, className: string): string {
  return `<p class="${className}" style="margin:0;font-family:${FONT};${WRAP}${style}">${html}</p>`;
}

/**
 * Full-width button built as a link inside a coloured table cell. Outlook's
 * Word engine ignores padding on links, so the cell carries the same padding
 * through `mso-padding-alt`; everywhere else the whole cell is the tap target.
 */
function buttonHtml(spec: ButtonSpec, colors: { fill: string; text: string; edge: string }): string {
  // Filled buttons get a visible edge in dark mode (a dark brand colour would vanish into the dark card); outline buttons keep their white fill.
  const darkEdge = colors.fill === PALETTE.card ? "" : ' class="tq-btn"';
  const link =
    `display:block;padding:13px 18px;border:2px solid ${colors.edge};border-radius:10px;font-family:${FONT};` +
    `font-size:16px;line-height:22px;font-weight:700;color:${colors.text};text-decoration:none;text-align:center;`;
  return (
    `<table ${TABLE}><tr><td align="center" bgcolor="${colors.fill}" style="background:${colors.fill};border-radius:10px;mso-padding-alt:13px 18px;">` +
    `<a href="${safeHref(spec.url)}" target="_blank"${darkEdge} style="${link}"><span style="color:${colors.text};">${esc(spec.label)}</span></a>` +
    `</td></tr></table>`
  );
}

function priceHtml(block: Extract<Block, { kind: "price" }>, theme: Theme): string {
  const label = `font-family:${FONT};font-size:13px;line-height:18px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;color:${PALETTE.muted};`;
  const amount = `font-family:${FONT};font-size:34px;line-height:40px;font-weight:800;color:${theme.ink};`;
  const note = `font-family:${FONT};font-size:16px;line-height:23px;color:${PALETTE.text};`;
  return (
    `<table ${TABLE}><tr><td align="center" class="tq-soft" style="padding:22px 14px;background:${theme.tint};border-radius:12px;text-align:center;">` +
    `<p class="tq-muted" style="margin:0 0 6px;${label}">${esc(block.label)}</p>` +
    `<p class="tq-ink tq-price" style="margin:0 0 10px;${amount}">${esc(block.amount)}</p>` +
    `<p class="tq-body" style="margin:0;${note}">${esc(block.note)}</p>` +
    `</td></tr></table>`
  );
}

function listHtml(block: Extract<Block, { kind: "list" }>, theme: Theme): string {
  const text = `font-family:${FONT};font-size:16px;line-height:23px;color:${PALETTE.text};`;
  const rows = block.items.map((item, index) => {
    const marker =
      block.marker === "check"
        ? `<span class="tq-link" style="color:${theme.accent};font-weight:700;">&#10003;</span>`
        : block.marker === "number"
          ? `<span class="tq-muted" style="color:${PALETTE.muted};font-weight:700;">${index + 1}.</span>`
          : `<span class="tq-muted" style="color:${PALETTE.muted};">&bull;</span>`;
    return (
      `<tr><td width="26" valign="top" style="width:26px;padding:3px 0;${text}">${marker}</td>` +
      `<td valign="top" class="tq-body" style="padding:3px 0;${WRAP}${text}">${esc(item)}</td></tr>`
    );
  });
  return `<table ${TABLE}>${rows.join("")}</table>`;
}

function rowsHtml(block: Extract<Block, { kind: "rows" }>, theme: Theme): string {
  const last = block.rows.length - 1;
  const rows = block.rows.map((row, index) => {
    const value = richHtml(row.value, theme);
    if (block.layout === "details") {
      return (
        `<tr><td width="92" valign="top" class="tq-muted" style="width:92px;padding:5px 8px 5px 0;font-family:${FONT};font-size:14px;line-height:23px;color:${PALETTE.muted};">${esc(row.label)}</td>` +
        `<td valign="top" class="tq-ink" style="padding:5px 0;${WRAP}font-family:${FONT};font-size:16px;line-height:23px;color:${theme.ink};">${value}</td></tr>`
      );
    }
    const border = index === last ? "" : `border-bottom:1px solid ${PALETTE.line};`;
    return (
      `<tr><td valign="top" class="tq-muted tq-line" style="padding:9px 12px 9px 0;${border}${WRAP}font-family:${FONT};font-size:15px;line-height:21px;color:${PALETTE.muted};">${esc(row.label)}</td>` +
      `<td valign="top" align="right" class="tq-ink tq-line" style="padding:9px 0;${border}${WRAP}font-family:${FONT};font-size:15px;line-height:21px;font-weight:600;color:${theme.ink};text-align:right;">${value}</td></tr>`
    );
  });
  return `<table ${TABLE}>${rows.join("")}</table>`;
}

function optionsHtml(block: Extract<Block, { kind: "options" }>, theme: Theme): string {
  const last = block.rows.length - 1;
  const rows = block.rows.map((row, index) => {
    const border = index === last ? "" : `border-bottom:1px solid ${PALETTE.line};`;
    const cell = `padding:11px 14px;${border}font-family:${FONT};font-size:15px;line-height:21px;`;
    const tag = row.tag
      ? ` <span class="tq-link" style="font-size:12px;font-weight:700;color:${theme.accent};white-space:nowrap;">&#10003;&nbsp;${esc(row.tag)}</span>`
      : "";
    const highlight = row.tag ? ` class="tq-soft" bgcolor="${theme.tint}"` : "";
    const background = row.tag ? `background:${theme.tint};` : "";
    return (
      `<tr${highlight}><td valign="top" class="tq-ink tq-line" style="${cell}${background}${WRAP}font-weight:700;color:${theme.ink};">${esc(row.label)}${tag}</td>` +
      `<td valign="top" align="right" class="tq-ink tq-line" style="${cell}${background}font-weight:600;color:${theme.ink};text-align:right;white-space:nowrap;">${esc(row.amount)}</td></tr>`
    );
  });
  return `<table ${TABLE} class="tq-line" style="border:1px solid ${PALETTE.line};border-radius:10px;border-collapse:separate;">${rows.join("")}</table>`;
}

function calloutHtml(block: Extract<Block, { kind: "callout" }>, theme: Theme): string {
  const urgent = block.tone === "urgent";
  const ink = urgent ? PALETTE.urgentInk : theme.ink;
  const body = urgent ? PALETTE.urgentInk : PALETTE.text;
  const box = urgent
    ? `background:${PALETTE.urgentBg};border:1px solid ${PALETTE.urgentLine};`
    : `background:${PALETTE.soft};border:1px solid ${PALETTE.line};`;
  const inkClass = urgent ? "tq-urgent-ink" : "tq-ink";
  const bodyClass = urgent ? "tq-urgent-ink" : "tq-body";
  const action = block.action
    ? `<div style="height:12px;line-height:12px;font-size:12px;">&nbsp;</div>` +
      buttonHtml(
        block.action,
        urgent
          ? { fill: PALETTE.urgentFill, text: "#ffffff", edge: PALETTE.urgentFill }
          : { fill: theme.primary, text: theme.onPrimary, edge: theme.primary },
      )
    : "";
  return (
    `<table ${TABLE}><tr><td class="${urgent ? "tq-urgent" : "tq-soft tq-line"}" style="padding:16px 18px;${box}border-radius:12px;">` +
    paragraph(esc(block.title), `font-size:17px;line-height:24px;font-weight:700;color:${ink};`, inkClass) +
    `<p class="${bodyClass}" style="margin:4px 0 0;font-family:${FONT};font-size:15px;line-height:22px;color:${body};">${richHtml(block.body, theme)}</p>` +
    action +
    `</td></tr></table>`
  );
}

/** Only a rating a review site could have given; anything else is a data error and is not shown at all. */
function validRating(rating: number): boolean {
  return Number.isFinite(rating) && rating >= 1 && rating <= 5;
}

/** Whole-number ratings are drawn as stars; anything else is stated in words so nothing is rounded up. */
function ratingText(rating: number): string {
  return `${rating} out of 5 stars`;
}

function quoteHtml(block: Extract<Block, { kind: "quote" }>, theme: Theme): string {
  const stars = !validRating(block.rating)
    ? ""
    : Number.isInteger(block.rating)
      ? `<span aria-label="${esc(ratingText(block.rating))}" style="letter-spacing:2px;">${"&#9733;".repeat(block.rating)}</span>`
      : esc(ratingText(block.rating));
  return (
    `<table ${TABLE}><tr><td style="padding:2px 0 2px 16px;border-left:3px solid ${theme.bar};">` +
    (stars ? paragraph(stars, `font-size:15px;line-height:20px;font-weight:700;color:${PALETTE.star};`, "tq-star") : "") +
    `<p class="tq-body" style="margin:${stars ? "6px" : "0"} 0 6px;${WRAP}font-family:${FONT};font-size:16px;line-height:24px;font-style:italic;color:${PALETTE.text};">&ldquo;${escMultiline(block.text.trim())}&rdquo;</p>` +
    paragraph(esc(block.attribution), `font-size:14px;line-height:20px;color:${PALETTE.muted};`, "tq-muted") +
    `</td></tr></table>`
  );
}

function blockHtml(block: Block, theme: Theme): string {
  switch (block.kind) {
    case "title":
      return `<h1 class="tq-ink" style="margin:0;${WRAP}font-family:${FONT};font-size:22px;line-height:29px;font-weight:700;color:${theme.ink};">${esc(block.text)}</h1>`;
    case "heading":
      return `<h2 class="tq-ink" style="margin:0;${WRAP}font-family:${FONT};font-size:16px;line-height:22px;font-weight:700;color:${theme.ink};">${esc(block.text)}</h2>`;
    case "text":
      return block.tone === "muted"
        ? paragraph(richHtml(block.content, theme), `font-size:14px;line-height:21px;color:${PALETTE.muted};`, "tq-muted")
        : paragraph(richHtml(block.content, theme), `font-size:16px;line-height:24px;color:${PALETTE.text};`, "tq-body");
    case "price":
      return priceHtml(block, theme);
    case "list":
      return listHtml(block, theme);
    case "rows":
      return rowsHtml(block, theme);
    case "options":
      return optionsHtml(block, theme);
    case "button":
      return block.style === "primary"
        ? buttonHtml(block, { fill: theme.primary, text: theme.onPrimary, edge: theme.primary })
        : buttonHtml(block, { fill: PALETTE.card, text: theme.accent, edge: theme.accent });
    case "callout":
      return calloutHtml(block, theme);
    case "quote":
      return quoteHtml(block, theme);
    case "image":
      // An image that cannot load from the web would only leave an empty frame.
      if (!isWebUrl(block.url)) return "";
      return (
        `<img src="${safeSrc(block.url)}" width="${CONTENT_WIDTH}" alt="${esc(block.alt)}" ` +
        `style="display:block;width:100%;max-width:${CONTENT_WIDTH}px;height:auto;border:0;border-radius:10px;font-family:${FONT};font-size:14px;color:${PALETTE.muted};">`
      );
    case "divider":
      return `<table ${TABLE}><tr><td class="tq-line" height="1" style="height:1px;border-top:1px solid ${PALETTE.line};font-size:0;line-height:0;">&nbsp;</td></tr></table>`;
  }
}

/** Space under a block, in px. Spacing lives in cell padding because Outlook ignores margins on tables. */
function gapAfter(block: Block, next: Block | undefined): number {
  if (!next) return 0;
  if (block.kind === "heading") return 8;
  if (block.kind === "title") return 12;
  if (block.kind === "button") return next.kind === "button" ? 10 : 24;
  if (block.kind === "text") return next.kind === "text" && block.tone === "muted" && next.tone === "muted" ? 6 : 16;
  if (block.kind === "price") return 16;
  return 22;
}

/** Table rows for the card body. */
export function blocksHtml(blocks: Block[], theme: Theme): string {
  const drawn = blocks.map((block) => ({ block, html: blockHtml(block, theme) })).filter((item) => item.html);
  return drawn
    .map(({ block, html }, index) => `<tr><td style="padding:0 0 ${gapAfter(block, drawn[index + 1]?.block)}px;">${html}</td></tr>`)
    .join("\n");
}

// ───────────────────────────── Plain text ─────────────────────────────

/**
 * Links are written out in full. A phone or mail link whose label already
 * shows the number or address is left alone, so "(512) 555-0142" is not
 * followed by the same digits again.
 */
function inlineText(part: Inline): string {
  if (typeof part === "string") return part;
  if (!part.href) return part.text;
  const target = part.href.replace(/^(mailto:|tel:)/i, "");
  const sameDigits = /^tel:/i.test(part.href) && part.text.replace(/\D/g, "").length >= 7;
  if (sameDigits || part.text.includes(target)) return part.text;
  return `${part.text} (${target})`;
}

export function richText(content: Rich): string {
  const all = parts(content);
  const only = all.length === 1 ? all[0] : null;
  // A line that is nothing but a web link reads better as "Label: address".
  if (only && typeof only !== "string" && only.href && /^https?:/i.test(only.href)) return `${only.text}: ${only.href}`;
  return all.map(inlineText).join("");
}

/** Web links get a line of their own so mail apps turn the whole address into a link. */
function buttonText(spec: ButtonSpec): string {
  return /^https?:/i.test(spec.url) ? `${spec.label}:\n${spec.url}` : inlineText({ text: spec.label, href: spec.url });
}

function blockText(block: Block): string {
  switch (block.kind) {
    case "title":
    case "heading":
      return block.text;
    case "text":
      return richText(block.content).trim();
    case "price":
      return `${block.label}: ${block.amount}\n${block.note}`;
    case "list":
      return block.items.map((item, index) => `${block.marker === "number" ? `${index + 1}.` : "-"} ${item}`).join("\n");
    case "rows":
      return block.rows.map((row) => `${row.label}: ${richText(row.value)}`).join("\n");
    case "options":
      return block.rows.map((row) => `- ${row.label}: ${row.amount}${row.tag ? ` (${row.tag})` : ""}`).join("\n");
    case "button":
      return buttonText(block);
    case "callout":
      return [block.title, richText(block.body), block.action ? buttonText(block.action) : ""].filter(Boolean).join("\n");
    case "quote":
      return `"${block.text.trim()}"\n${block.attribution}${validRating(block.rating) ? ` (${ratingText(block.rating)})` : ""}`;
    case "image":
      // A photo adds nothing a text reader can use.
      return "";
    case "divider":
      return "----";
  }
}

export function blocksText(blocks: Block[]): string {
  const out: string[] = [];
  blocks.forEach((block, index) => {
    const text = blockText(block);
    if (!text) return;
    // A heading stays attached to the block it introduces, and consecutive fine-print lines read as one paragraph.
    const previous = blocks[index - 1];
    const finePrint = block.kind === "text" && block.tone === "muted" && previous?.kind === "text" && previous.tone === "muted";
    const attached = previous?.kind === "heading" || finePrint;
    out.push(attached ? text : (out.length ? "\n" : "") + text);
  });
  return out.join("\n");
}
