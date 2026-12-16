import { vi } from "vitest";
import { cookieJar, outbox } from "./helpers";
import type { OutgoingEmail } from "@/server/email/types";

// `cookies()` throws outside a request, so route handlers called directly get a recording jar instead.
vi.mock("next/headers", () => ({ cookies: async () => cookieJar }));

// The outbox and templates belong to the email module; here only what gets queued matters.
vi.mock("@/server/email/send", () => ({
  queueEmail: async (email: OutgoingEmail) => {
    outbox.push(email);
    return "eml_test";
  },
}));
vi.mock("@/server/email/render", () => ({
  renderEmail: (kind: string, data: Record<string, unknown>) => ({ subject: kind, preheader: "", html: "", text: JSON.stringify(data) }),
}));
