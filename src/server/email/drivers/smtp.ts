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
    const smtpError = err as NodemailerError;
    throw deliveryError(`SMTP delivery failed: ${errorMessage(err)}`, smtpError.permanent === true, { recipientRejected: isDeadMailbox(smtpError) });
  }
};

/**
 * A hard bounce: the recipient was refused at RCPT TO with an enhanced status
 * code that names the address itself (5.1.1 no such mailbox, 5.1.2 no such
 * domain, 5.1.10 domain accepts no mail). Other permanent refusals, such as
 * "relaying denied" (5.7.1), are about our account or configuration and must
 * never block a customer's address.
 */
function isDeadMailbox(err: NodemailerError): boolean {
  return err.permanent === true && err.code === "EENVELOPE" && /^5\d\d[ -]5\.1\.(1|2|10)\b/.test(err.response ?? "");
}
