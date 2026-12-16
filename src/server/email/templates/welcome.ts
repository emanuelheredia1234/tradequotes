import "server-only";
import { APP_NAME } from "@/lib/defaults";
import { firstName } from "@/lib/format";
import { accountEmail, type EmailDoc } from "../layout";
import type { EmailTemplates } from "../types";
import { greeting } from "./shared";

/** Welcome after sign-up: the setup steps in the order the dashboard asks for them. */
export function welcome(data: EmailTemplates["welcome"]): EmailDoc {
  return accountEmail(
    {
      subject: `Welcome to ${APP_NAME}`,
      preheader: "Your account is ready. Here is what to set up first.",
      blocks: [
        greeting(firstName(data.name)),
        { kind: "title", text: "Your account is ready" },
        { kind: "text", content: "Set these up and your quote form can start taking requests:" },
        {
          kind: "list",
          marker: "number",
          items: [
            "Add your website so your services, colors and logo are pulled in.",
            "Upload photos of finished jobs. Your ads are built from them.",
            "Check your price book. Every estimate is calculated from it.",
            "Connect your social accounts so posts can be published for you.",
            "Share your quote form link.",
          ],
        },
        { kind: "button", style: "primary", label: "Open your dashboard", url: data.dashboardUrl },
      ],
    },
    `You're receiving this because you created a ${APP_NAME} account.`,
  );
}
