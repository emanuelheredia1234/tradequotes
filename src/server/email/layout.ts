import "server-only";
import { contrast, ensureContrast, mix, normalizeHex, readableOn } from "@/lib/color";
import { APP_NAME } from "@/lib/defaults";
import { CONTENT_WIDTH, FONT, PALETTE, blocksHtml, blocksText, richHtml, richText, type Block, type Rich, type Theme } from "./blocks";
import { esc, isWebUrl, oneLine, safeSrc, sentence } from "./html";
import type { EmailBusiness, RenderedEmail, Unsubscribable } from "./types";

/** Everything needed to render one email; templates build this and nothing else. */
export interface EmailDoc {
  subject: string;
  preheader: string;
  /** Who the email presents itself as, at the top of the card. */
  sender: { name: string; logoUrl: string | null };
  theme: Theme;
  blocks: Block[];
  footer: Rich[];
}

interface Content {
  subject: string;
  preheader: string;
  blocks: Block[];
}

const WHITE = "#ffffff";

/** Theme from a contractor's brand colours, adjusted so every pairing stays readable. */
export function brandTheme(colors: EmailBusiness["colors"]): Theme {
  const brand = normalizeHex(colors.primary, "#16324f");
  const accent = ensureContrast(brand, WHITE, 4.5);
  // A brand colour close to white would make a button nobody can see on the white card.
  const primary = contrast(brand, WHITE) < 1.5 ? accent : brand;
  return {
    bar: primary,
    primary,
    onPrimary: readableOn(primary),
    accent,
    ink: ensureContrast(normalizeHex(colors.ink, "#0b1220"), WHITE, 7),
    tint: mix(brand, WHITE, 0.93),
  };
}

/** Look of emails the platform sends in its own name (account mail, contractor alerts). */
const PLATFORM_THEME: Theme = {
  bar: "#f05a1a",
  primary: "#0c1524",
  onPrimary: WHITE,
  accent: ensureContrast("#f05a1a", WHITE, 4.5),
  ink: "#0c1524",
  tint: PALETTE.soft,
};

/**
 * An email to a homeowner, presented as coming from the contractor. The footer
 * carries what the law asks of the sender: name, postal address, licence number
 * and who delivered it. Pass `unsubscribe` for anything that is not purely
 * transactional; it adds the reason line and the one-step opt-out link.
 */
export function customerEmail(business: EmailBusiness, content: Content, unsubscribe?: Unsubscribable): EmailDoc {
  if (unsubscribe) assertCommercialFooter(business, unsubscribe);
  const identity = [business.name, business.postalAddress].filter(Boolean).join(" · ");
  const footer: Rich[] = [identity];
  if (business.licenseNumber) footer.push(business.licenseNumber);
  footer.push(`Sent for ${business.name} by ${APP_NAME}.`);
  if (unsubscribe) {
    footer.push(unsubscribe.reason);
    footer.push([{ text: "Unsubscribe", href: unsubscribe.unsubscribeUrl }]);
  }
  return { ...content, sender: { name: business.name, logoUrl: business.logoUrl }, theme: brandTheme(business.colors), footer };
}

/**
 * A commercial email without the sender's postal address or a working opt-out
 * breaks the law on every copy sent, so it is refused at render time rather
 * than sent with a gap. Callers hold such emails until the business has an
 * address; reaching this is a bug.
 */
function assertCommercialFooter(business: EmailBusiness, unsubscribe: Unsubscribable): void {
  if (!business.postalAddress.trim()) throw new Error("A commercial email needs the business postal address");
  if (!isWebUrl(unsubscribe.unsubscribeUrl)) throw new Error("A commercial email needs a web unsubscribe link");
  if (!unsubscribe.reason.trim()) throw new Error("A commercial email needs the line saying why it was received");
}

/** A notification to the contractor or their staff, sent in the platform's own name. */
export function contractorEmail(business: EmailBusiness, content: Content): EmailDoc {
  return {
    ...content,
    sender: { name: APP_NAME, logoUrl: null },
    theme: PLATFORM_THEME,
    footer: [sentence(`${APP_NAME} sent this because you get notifications for ${business.name}`), "You can change who receives them in your dashboard settings."],
  };
}

/** Account mail (password reset, welcome). */
export function accountEmail(content: Content, reason: string): EmailDoc {
  return { ...content, sender: { name: APP_NAME, logoUrl: null }, theme: PLATFORM_THEME, footer: [reason] };
}

// ───────────────────────────── Shell ─────────────────────────────

/**
 * Everything essential is inline. This block only adds what inline styles
 * cannot express, for the clients that honour it: tighter gutters on phones
 * and a designed dark theme (Apple Mail). Clients that strip it still get a
 * complete light email whose text and background colours are always set as a
 * pair, which is what keeps automatic dark-mode inversion legible.
 */
const STYLE = `
body,table,td,a{-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
table,td{mso-table-lspace:0pt;mso-table-rspace:0pt}
img{-ms-interpolation-mode:bicubic}
a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}
@media (max-width:480px){
.tq-gutter{padding:12px 8px!important}
.tq-pad{padding-left:18px!important;padding-right:18px!important}
.tq-price{font-size:29px!important;line-height:36px!important}
}
@media (prefers-color-scheme:dark){
.tq-page{background:#0e131d!important}
.tq-card{background:#171d2a!important;border-color:#2b3447!important}
.tq-ink{color:#f4f6fa!important}
.tq-body{color:#d5dae4!important}
.tq-muted{color:#9ba5b6!important}
.tq-line{border-color:#2b3447!important}
.tq-soft{background:#202838!important}
.tq-link{color:#9cc3ff!important}
.tq-star{color:#f0c36a!important}
.tq-btn{border-color:#5c6880!important}
.tq-logo{background:#ffffff!important;padding:6px!important;border-radius:8px!important}
.tq-urgent{background:#3b1614!important;border-color:#7d2a25!important}
.tq-urgent-ink{color:#ffdcd8!important}
}`.trim();

/** Invisible padding after the preheader so inbox previews do not continue with body text. */
const PREHEADER_FILLER = "&#847;&zwnj;&nbsp;".repeat(60);

const TABLE = 'role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"';

function headerHtml(doc: EmailDoc): string {
  const name = esc(doc.sender.name);
  const nameStyle = `font-family:${FONT};font-size:18px;line-height:24px;font-weight:700;color:${doc.theme.ink};`;
  if (!doc.sender.logoUrl || !isWebUrl(doc.sender.logoUrl)) return `<p class="tq-ink" style="margin:0;${nameStyle}">${name}</p>`;
  // The width attribute is for Outlook; other clients size the logo by its height so wide and square marks both sit well.
  // The alt text is styled because it is all a reader sees while images are blocked.
  return (
    `<img src="${safeSrc(doc.sender.logoUrl)}" width="132" alt="${name}" class="tq-logo tq-ink" ` +
    `style="display:block;width:auto;height:auto;max-width:180px;max-height:56px;border:0;${nameStyle}">`
  );
}

function footerHtml(doc: EmailDoc): string {
  // Footer links are part of the fine print, not calls to action, so they take the text colour.
  const theme: Theme = { ...doc.theme, accent: PALETTE.muted, ink: PALETTE.muted };
  return doc.footer
    .map(
      (line) =>
        `<p class="tq-muted" style="margin:0 0 6px;font-family:${FONT};font-size:13px;line-height:19px;color:${PALETTE.muted};text-align:center;">${richHtml(line, theme)}</p>`,
    )
    .join("\n");
}

function documentHtml(doc: EmailDoc, subject: string, preheader: string): string {
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${esc(subject)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>
${STYLE}
</style>
</head>
<body class="tq-page" style="margin:0;padding:0;width:100%;background:${PALETTE.page};">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;color:transparent;font-size:1px;line-height:1px;mso-hide:all;">${esc(preheader)}${PREHEADER_FILLER}</div>
<table ${TABLE} class="tq-page" bgcolor="${PALETTE.page}" style="background:${PALETTE.page};">
<tr><td align="center" class="tq-gutter" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table ${TABLE} style="max-width:600px;margin:0 auto;">
<tr><td height="6" bgcolor="${doc.theme.bar}" style="height:6px;background:${doc.theme.bar};border-radius:14px 14px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td class="tq-card" bgcolor="${PALETTE.card}" style="background:${PALETTE.card};border:1px solid ${PALETTE.line};border-top:0;border-radius:0 0 14px 14px;">
<table ${TABLE}>
<tr><td class="tq-pad" style="padding:22px 24px 0;">${headerHtml(doc)}</td></tr>
<tr><td class="tq-pad" style="padding:20px 24px 28px;">
<table ${TABLE} style="max-width:${CONTENT_WIDTH}px;">
${blocksHtml(doc.blocks, doc.theme)}
</table>
</td></tr>
</table>
</td></tr>
<tr><td class="tq-pad" style="padding:20px 24px 8px;">
${footerHtml(doc)}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
}

function documentText(doc: EmailDoc): string {
  return [doc.sender.name, "", blocksText(doc.blocks), "", "--", ...doc.footer.map(richText)].join("\n") + "\n";
}

/** Renders a document to the HTML and plain-text parts of one message. */
export function renderDoc(doc: EmailDoc): RenderedEmail {
  const subject = oneLine(doc.subject);
  const preheader = oneLine(doc.preheader);
  return { subject, preheader, html: documentHtml(doc, subject, preheader), text: documentText(doc) };
}
