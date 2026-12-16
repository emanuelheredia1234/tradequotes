import { Check } from "lucide-react";

const RULES = [
  { title: "Your prices", body: "Estimates are calculated from the price list you edit. A request for work that is not on it waits for you instead of going out." },
  { title: "Your approval", body: "Send estimates automatically, hold every one for review, or auto-send only below an amount you choose." },
  { title: "Your name", body: "Customers hear from your business, and their replies come to your inbox." },
  { title: "Your hours", body: "Visits can only be booked in the windows you open, with the notice you ask for." },
];

/** Answers the worry behind every automated quote: who is in charge of what the customer is told. */
export function Control() {
  return (
    <section className="pb-16 sm:pb-24">
      <div className="container-page">
        <div className="rounded-3xl bg-ink px-6 py-10 text-white sm:px-10 sm:py-14 lg:grid lg:grid-cols-[0.8fr_1.2fr] lg:gap-14 lg:px-14">
          <div>
            <p className="text-sm font-bold uppercase tracking-wider text-brand-bright">You set the rules</p>
            <h2 className="mt-2 text-3xl font-extrabold tracking-tight sm:text-[40px] sm:leading-[1.1]">It works for you, on your terms.</h2>
            <p className="mt-4 text-lg leading-relaxed text-white/70">Automation is only useful when it says what you would have said. So every number, time and word starts from something you set.</p>
          </div>
          <ul className="mt-9 grid gap-x-8 gap-y-7 sm:grid-cols-2 lg:mt-1">
            {RULES.map((rule) => (
              <li key={rule.title} className="flex gap-3.5">
                <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-brand">
                  <Check className="size-4" strokeWidth={3} aria-hidden="true" />
                </span>
                <div>
                  <h3 className="text-lg font-bold tracking-tight">{rule.title}</h3>
                  <p className="mt-1 text-[15px] leading-relaxed text-white/70">{rule.body}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
