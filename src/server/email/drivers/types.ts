import "server-only";
import { PermanentJobError } from "../../jobs/queue";
import type { EmailAttachment } from "../types";

/** One stored email, ready to hand to a provider. */
export interface EmailMessage {
  /** Our id for the email; also the idempotency key, so a retried send can never deliver twice. */
  id: string;
  from: string;
  to: string;
  replyTo: string | null;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  attachments: EmailAttachment[];
}

export type EmailProvider = "resend" | "smtp" | "log";

export interface Delivery {
  provider: EmailProvider;
  /** The provider's own id for the message, when it gives one. */
  providerId: string | null;
}

/**
 * Sends one message. Throws PermanentJobError when trying again cannot help
 * (the provider refused this message or this account) and a plain Error when
 * it might (network trouble, rate limits, provider outages).
 */
export type EmailDriver = (message: EmailMessage) => Promise<Delivery>;

/**
 * Builds the error a driver throws. Provider replies often quote the
 * recipient; the text ends up in logs and in the outbox, where customer
 * addresses do not belong, so they are masked here.
 */
export function deliveryError(message: string, permanent: boolean): Error {
  const safe = message.replace(/[^\s<>()"']+@[^\s<>()"']+/g, "[address]");
  return permanent ? new PermanentJobError(safe) : new Error(safe);
}
