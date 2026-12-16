import "server-only";
import type { EmailDriver } from "./types";

/**
 * Used when no email provider is configured. Nothing leaves the server: the
 * stored email is simply marked as sent, and the dashboard shows it in an
 * outbox, so the whole app can be tried before any key exists.
 */
export const logDriver: EmailDriver = async () => ({ provider: "log", providerId: null });
