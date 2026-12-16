import "server-only";
import { emailConfig } from "../../env";
import { logDriver } from "./log";
import { resendDriver } from "./resend";
import { smtpDriver } from "./smtp";
import type { EmailDriver, EmailProvider } from "./types";

const DRIVERS: Record<EmailProvider, EmailDriver> = { resend: resendDriver, smtp: smtpDriver, log: logDriver };

/** The driver for the current configuration: Resend, then SMTP, otherwise the in-app outbox. */
export function emailDriver(): EmailDriver {
  return DRIVERS[emailConfig().driver];
}
