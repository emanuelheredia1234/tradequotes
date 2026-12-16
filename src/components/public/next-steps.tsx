import { CalendarCheck, Mail, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/cn";

/**
 * Three promises that hold for every business on the platform: the estimate
 * screen and email are automatic, booking is online when the contractor
 * turned it on, and asking commits the homeowner to nothing.
 */
export function NextSteps({ ownerName, businessName, bookingEnabled, className }: { ownerName: string; businessName: string; bookingEnabled: boolean; className?: string }) {
  const who = ownerName || businessName;
  const items = [
    {
      icon: Mail,
      title: "See your price range",
      text: "Most jobs get a price range on the next screen. A copy goes to your email.",
    },
    bookingEnabled
      ? {
          icon: CalendarCheck,
          title: "Pick a time that suits you",
          text: `Choose when ${who} comes by to see the job and confirm the price.`,
        }
      : {
          icon: CalendarCheck,
          title: "Confirm the details",
          text: `${who} confirms the exact price with you before any work is agreed.`,
        },
    {
      icon: ShieldCheck,
      title: "No obligation",
      text: "Asking for an estimate commits you to nothing.",
    },
  ];
  return (
    <section aria-labelledby="next-steps-title" className={cn("rounded-(--radius-card) border border-line bg-surface p-5", className)}>
      <h2 id="next-steps-title" className="text-base font-bold text-ink">
        What happens next
      </h2>
      <ol className="mt-3 space-y-3.5">
        {items.map(({ icon: Icon, title, text }) => (
          <li key={title} className="flex gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-(--brand-soft) text-(--brand-ink)">
              <Icon className="size-[18px]" aria-hidden="true" />
            </span>
            <span className="text-sm leading-snug">
              <span className="block font-semibold text-ink">{title}</span>
              <span className="text-muted">{text}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
