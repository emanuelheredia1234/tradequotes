import "server-only";
import { createTransport, type NodemailerError, type Transporter } from "nodemailer";
import { env } from "../../env";
import { errorMessage } from "../../log";
import { deliveryError, type EmailDriver } from "./types";

/** One transport per SMTP URL, so connections and the parsed configuration are reused between sends. */
let cached: { url: string; transport: Transporter } | null = null;

function transportFor(url: string): Transporter {
  if (cached?.url !== url) cached = { url, transport: createTransport(url) };
  return cached.transport;
}

export const smtpDriver: EmailDriver = async (message) => {
  const url = env().SMTP_URL;
  if (!url) throw deliveryError("SMTP_URL is not set", true);
  try {
    const info = await transportFor(url).sendMail({
      from: message.from,
      to: message.to,
      replyTo: message.replyTo ?? undefined,
      subject: message.subject,
      html: message.html,
      text: message.text,
      headers: message.headers,
      attachments: message.attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.contentBase64, "base64"), contentType: a.contentType })),
    });
    return { provider: "smtp", providerId: info.messageId || null };
  } catch (err) {
    // Nodemailer marks 5xx replies (mailbox does not exist, sender not allowed) as permanent; 4xx replies and connection failures are not.
    throw deliveryError(`SMTP delivery failed: ${errorMessage(err)}`, (err as NodemailerError).permanent === true);
  }
};
