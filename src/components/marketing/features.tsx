import { Calculator, CalendarClock, Images, MailCheck, Route, Smartphone, type LucideIcon } from "lucide-react";

interface Feature {
  icon: LucideIcon;
  title: string;
  body: string;
}

const FEATURES: Feature[] = [
  {
    icon: Images,
    title: "Ads from your real photos",
    body: "Image and video ads built from your own finished jobs, in the right shape for every platform: feed posts, stories and short videos. No stock photos.",
  },
  {
    icon: Calculator,
    title: "Instant estimates from your price list",
    body: "Each request is priced from the price list you set, with the totals worked out by the app. You decide whether estimates go out on their own or wait for your approval.",
  },
  {
    icon: CalendarClock,
    title: "Online booking with reminders",
    body: "Customers pick an arrival window from the hours you set. You both get a confirmation, and reminders go out before the visit.",
  },
  {
    icon: MailCheck,
    title: "Automatic follow-ups",
    body: "When a customer has their estimate but has not booked, friendly follow-up emails go out on your schedule and stop as soon as they book or opt out.",
  },
  {
    icon: Route,
    title: "Know which post brought each request",
    body: "Every ad carries its own tracked link, so each request shows the post and platform it came from. Do more of what works.",
  },
  {
    icon: Smartphone,
    title: "Works from your phone",
    body: "Upload photos from the job site, check an estimate, see tomorrow's visits. Every screen is built for a phone first.",
  },
];

export function Features() {
  return (
    <section id="features" className="scroll-mt-20 py-16 sm:py-24">
      <div className="container-page">
        <div className="max-w-2xl">
          <p className="text-sm font-bold uppercase tracking-wider text-brand-strong">Features</p>
          <h2 className="mt-2 text-3xl font-extrabold tracking-tight text-ink sm:text-[40px] sm:leading-[1.1]">Everything between the photo and the job</h2>
          <p className="mt-4 text-lg leading-relaxed text-muted">Marketing, quoting and scheduling usually mean three tools and a lot of evenings. Here they are one flow that runs while you work.</p>
        </div>
        <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:mt-14 lg:grid-cols-3 lg:gap-5">
          {FEATURES.map(({ icon: Icon, title, body }) => (
            <li key={title} className="rounded-(--radius-card) border border-line bg-surface p-6 shadow-card">
              <span className="flex size-11 items-center justify-center rounded-xl bg-brand-soft text-brand-strong">
                <Icon className="size-[22px]" aria-hidden="true" />
              </span>
              <h3 className="mt-4 text-lg font-bold tracking-tight text-ink">{title}</h3>
              <p className="mt-1.5 text-[15px] leading-relaxed text-muted">{body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
