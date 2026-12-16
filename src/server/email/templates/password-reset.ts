import "server-only";
import { APP_NAME } from "@/lib/defaults";
import { plural } from "@/lib/format";
import { accountEmail, type EmailDoc } from "../layout";
import type { EmailTemplates } from "../types";

function duration(minutes: number): string {
  return minutes % 60 === 0 ? plural(minutes / 60, "hour") : plural(minutes, "minute");
}

/** Password reset link. Says nothing about whether anyone signed in, only how to use or ignore the link. */
export function passwordReset(data: EmailTemplates["password_reset"]): EmailDoc {
  return accountEmail(
    {
      subject: `Reset your ${APP_NAME} password`,
      preheader: `The link works for ${duration(data.expiresMinutes)}.`,
      blocks: [
        { kind: "title", text: "Reset your password" },
        { kind: "text", content: `Use the button below to choose a new password. The link works for ${duration(data.expiresMinutes)} and can be used once.` },
        { kind: "button", style: "primary", label: "Choose a new password", url: data.resetUrl },
        { kind: "text", tone: "muted", content: "Didn't ask for this? You can ignore this email. Your password stays the same." },
      ],
    },
    `You're receiving this because a password reset was requested for your ${APP_NAME} account.`,
  );
}
