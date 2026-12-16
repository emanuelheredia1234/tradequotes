import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MailX } from "lucide-react";
import { NOT_NOW_PARAM } from "@/server/email/unsubscribe";
import { logoPath } from "@/server/businesses/public";
import { leadByUnsubscribeToken } from "@/server/leads/view";
import { brandStyle } from "@/components/public/brand-theme";
import { BusinessMark } from "@/components/public/business";
import { UnsubscribeButton } from "@/components/public/unsubscribe-button";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: "Email preferences" },
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

/** "dana@example.com" → "d•••@example.com": enough to recognise, not enough to harvest from a forwarded link. */
function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "your address";
  return `${local.slice(0, 1)}•••@${domain}`;
}

/**
 * Landing page of every unsubscribe link. Opening it changes nothing (mail
 * scanners open links); the button does the work.
 */
export default async function UnsubscribePage(props: PageProps<"/unsubscribe/[token]">) {
  const { token } = await props.params;
  const search = await props.searchParams;
  const found = await leadByUnsubscribeToken(token);
  if (!found) notFound();
  const { lead, business } = found;
  const notNow = search[NOT_NOW_PARAM] === "1";
  const action = `/u/${encodeURIComponent(token)}${notNow ? `?${NOT_NOW_PARAM}=1` : ""}`;
  const mark = { name: business.name, logoUrl: await logoPath(business) };

  return (
    <div style={brandStyle(business.brand.colors)} className="flex min-h-dvh items-center justify-center px-4 py-12">
      <main className="w-full max-w-md">
        <div className="mb-5 flex justify-center">
          <BusinessMark business={mark} />
        </div>
        <div className="rounded-(--radius-card) border border-line bg-surface p-6 text-center shadow-card sm:p-8">
          <MailX className="mx-auto size-10 text-(--brand-ink)" aria-hidden="true" />
          <h1 className="mt-4 text-xl font-extrabold tracking-tight text-ink">{notNow ? "Stop reminders about this estimate" : `Unsubscribe from ${business.name} emails`}</h1>
          <p className="mt-2 mb-6 text-[15px] leading-relaxed text-muted">
            {notNow
              ? `${business.name} will stop sending reminders about your ${lead.serviceName.toLowerCase()} estimate to ${maskEmail(lead.email)}. Your estimate link keeps working.`
              : `${business.name} will stop sending estimate emails and follow-ups to ${maskEmail(lead.email)}.`}
          </p>
          <UnsubscribeButton
            action={action}
            label={notNow ? "Stop reminders about this estimate" : "Unsubscribe"}
            doneTitle={notNow ? "Reminders stopped" : "You are unsubscribed"}
            doneText={notNow ? "You will not get more reminders about this estimate." : `You will not get more estimate emails or follow-ups from ${business.name}.`}
          />
        </div>
      </main>
    </div>
  );
}
