import "server-only";
import { env } from "../../env";
import { errorMessage } from "../../log";
import { deliveryError, type EmailDriver, type EmailMessage } from "./types";

const ENDPOINT = "https://api.resend.com/emails";
const TIMEOUT_MS = 20_000;

/** Request body of POST /emails (https://resend.com/docs/api-reference/emails/send-email). */
interface ResendBody {
  from: string;
  to: string[];
  subject: string;
  html: string;
  text: string;
  reply_to?: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; content: string; content_type: string }[];
}

function requestBody(message: EmailMessage): ResendBody {
  const body: ResendBody = { from: message.from, to: [message.to], subject: message.subject, html: message.html, text: message.text };
  if (message.replyTo) body.reply_to = message.replyTo;
  if (Object.keys(message.headers).length) body.headers = message.headers;
  if (message.attachments.length) {
    body.attachments = message.attachments.map((a) => ({ filename: a.filename, content: a.contentBase64, content_type: a.contentType }));
  }
  return body;
}

/** Resend answers errors with `{ statusCode, name, message }`; anything else is reported by status alone. */
async function errorDetail(response: Response): Promise<{ name: string; message: string }> {
  try {
    const data = (await response.json()) as { name?: unknown; message?: unknown };
    return { name: typeof data.name === "string" ? data.name : "", message: typeof data.message === "string" ? data.message : "" };
  } catch {
    return { name: "", message: "" };
  }
}

/**
 * Worth another try: provider outages, timeouts and rate limits, plus the one
 * conflict that only means our previous attempt for the same idempotency key
 * is still being processed. Every other 4xx says this request or this account
 * is refused, which a retry cannot change.
 */
function isRetryable(status: number, name: string): boolean {
  return status >= 500 || status === 408 || status === 429 || (status === 409 && name === "concurrent_idempotent_requests");
}

export const resendDriver: EmailDriver = async (message) => {
  const apiKey = env().RESEND_API_KEY;
  if (!apiKey) throw deliveryError("RESEND_API_KEY is not set", true);

  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": message.id },
      body: JSON.stringify(requestBody(message)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw deliveryError(`Could not reach Resend: ${errorMessage(err)}`, false);
  }

  if (!response.ok) {
    const detail = await errorDetail(response);
    const label = [response.status, detail.name].filter(Boolean).join(" ");
    throw deliveryError(`Resend refused the email (${label})${detail.message ? `: ${detail.message}` : ""}`, !isRetryable(response.status, detail.name));
  }
  const data = (await response.json().catch(() => ({}))) as { id?: unknown };
  return { provider: "resend", providerId: typeof data.id === "string" ? data.id : null };
};
