import { ChevronDown } from "lucide-react";

const QUESTIONS = [
  {
    q: "How are estimates calculated?",
    a: "From your own price list. When you sign up you get a starting price list for your trade, and you edit it to match what you charge. When a customer answers the questions on your quote page, the app works out a low and a high figure from those prices. AI helps read the customer's description and photos, size the job and write a clear summary; the arithmetic is always done by the app. If a request includes work that is not on your price list, the AI may suggest a range for it, and that estimate is held for you to review before the customer sees it. Every estimate is labelled as an online estimate that is confirmed after a visit. It is not a binding offer.",
  },
  {
    q: "Who does the customer hear from?",
    a: "You. Estimate, booking and follow-up emails carry your business name, replies go to your email address, and the footer shows your business mailing address. Follow-up emails include an unsubscribe link, and customers are never sent text messages.",
  },
  {
    q: "What do I need to get started?",
    a: "An email address and your business name. A website helps, because the app reads it to fill in your profile, but it is optional. To publish ads you add some photos of finished work and connect your social accounts. Before estimates are emailed to customers you check your price list and add your business mailing address.",
  },
  {
    q: "Do estimates have to go out automatically?",
    a: "No. You can hold every estimate until you approve it, or let small jobs go out automatically and review the big ones. The customer is told right away that their request arrived either way.",
  },
  {
    q: "What happens to the photos my customers send?",
    a: "Photos a customer attaches to a quote request are used to prepare that estimate and nothing else, which can include the AI looking at them to help size the job. They stay private to your business, their location data is removed, and they are never used in ads.",
  },
];

/** Native disclosure elements: the answers work with the keyboard and with JavaScript off. */
export function Faq() {
  return (
    <section id="faq" className="scroll-mt-20 border-t border-line bg-surface py-16 sm:py-24">
      <div className="container-page lg:grid lg:grid-cols-[0.7fr_1.3fr] lg:gap-14">
        <div>
          <p className="text-sm font-bold uppercase tracking-wider text-brand-strong">Questions</p>
          <h2 className="mt-2 text-3xl font-extrabold tracking-tight text-ink sm:text-[40px] sm:leading-[1.1]">Straight answers</h2>
          <p className="mt-4 text-lg leading-relaxed text-muted">What contractors ask before they trust software with a customer.</p>
        </div>
        <div className="mt-8 divide-y divide-line border-y border-line lg:mt-0">
          {QUESTIONS.map(({ q, a }) => (
            <details key={q} className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-left text-lg font-bold tracking-tight text-ink [&::-webkit-details-marker]:hidden">
                {q}
                <ChevronDown className="size-5 shrink-0 text-muted transition-transform duration-200 group-open:rotate-180" aria-hidden="true" />
              </summary>
              <p className="-mt-1 max-w-2xl pb-6 text-[16px] leading-relaxed text-ink-2">{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
