import { CalendarCheck, Images, Megaphone, type LucideIcon } from "lucide-react";

interface Step {
  icon: LucideIcon;
  title: string;
  body: string;
  /** What is left for the contractor to do at this step. */
  yourPart: string;
}

const STEPS: Step[] = [
  {
    icon: Images,
    title: "Add your website and job photos",
    body: "Paste your web address and upload photos of finished work straight from your phone. TradeQuotes reads your site to fill in your services, service area and brand colours.",
    yourPart: "Paste a link, pick your photos",
  },
  {
    icon: Megaphone,
    title: "Your ads and quote page go live",
    body: "It builds image and video ads from your real photos, sized for each platform, and posts them to the social accounts you connect. Every ad links to your own quote request page.",
    yourPart: "Approve the ads you like",
  },
  {
    icon: CalendarCheck,
    title: "Customers get an estimate and book",
    body: "A homeowner answers a few questions, receives an estimate range from your price list by email, and picks a time for a visit. The request and the booking land in your dashboard.",
    yourPart: "Show up and win the job",
  },
];

export function HowItWorks() {
  return (
    <section id="how" className="scroll-mt-20 border-y border-line bg-surface py-16 sm:py-24">
      <div className="container-page">
        <div className="max-w-2xl">
          <p className="text-sm font-bold uppercase tracking-wider text-brand-strong">How it works</p>
          <h2 className="mt-2 text-3xl font-extrabold tracking-tight text-ink sm:text-[40px] sm:leading-[1.1]">From job photo to booked visit in three steps</h2>
        </div>
        <ol className="mt-10 grid gap-5 lg:mt-14 lg:grid-cols-3 lg:gap-6">
          {STEPS.map(({ icon: Icon, title, body, yourPart }, index) => (
            <li key={title} className="relative flex flex-col rounded-(--radius-card) border border-line bg-paper p-6 sm:p-7">
              <div className="flex items-center justify-between">
                <span className="flex size-12 items-center justify-center rounded-2xl bg-ink text-white">
                  <Icon className="size-6" aria-hidden="true" />
                </span>
                <span className="tabular text-5xl font-extrabold leading-none tracking-tight text-line-strong" aria-hidden="true">
                  {index + 1}
                </span>
              </div>
              <h3 className="mt-5 text-xl font-bold tracking-tight text-ink">
                <span className="sr-only">Step {index + 1}: </span>
                {title}
              </h3>
              <p className="mt-2 flex-1 text-[15px] leading-relaxed text-muted">{body}</p>
              <p className="mt-5 border-t border-line pt-4 text-sm text-ink-2">
                <span className="font-semibold text-muted">Your part: </span>
                <span className="font-semibold">{yourPart}</span>
              </p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
