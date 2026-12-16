import type { ReactNode } from "react";

/** Date of the last change to either document. Update it whenever their wording changes. */
export const LEGAL_UPDATED = "December 16, 2026";

export function LegalPage({ title, intro, children }: { title: string; intro: ReactNode; children: ReactNode }) {
  return (
    <article className="mx-auto max-w-3xl">
      <p className="text-sm font-semibold text-muted">Last updated {LEGAL_UPDATED}</p>
      <h1 className="mt-2 text-4xl font-extrabold tracking-tight text-ink sm:text-5xl">{title}</h1>
      <div className="mt-5 space-y-4 text-lg leading-relaxed text-ink-2">{intro}</div>
      <div className="mt-10 space-y-10">{children}</div>
    </article>
  );
}

/** One titled part of a legal document. The paragraphs, lists and links inside it are styled here so the pages stay plain markup. */
export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-8">
      <h2 className="text-2xl font-bold tracking-tight text-ink">{title}</h2>
      <div className="mt-3 space-y-4 text-[17px] leading-relaxed text-ink-2 [&_a]:font-semibold [&_a]:text-brand-strong [&_a]:underline [&_a]:underline-offset-4 [&_h3]:pt-2 [&_h3]:text-lg [&_h3]:font-bold [&_h3]:text-ink [&_li]:pl-1 [&_strong]:font-semibold [&_strong]:text-ink [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-6">
        {children}
      </div>
    </section>
  );
}

/** How to reach the operator, or the honest fallback when no address was configured. */
export function ContactLine({ supportEmail }: { supportEmail: string | null }) {
  if (supportEmail) {
    return (
      <p>
        Email <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
      </p>
    );
  }
  return (
    <p>
      If you are a customer, reply to the email your contractor sent you and they will help or pass your request on. If you have a contractor account, use the contact details you were
      given when you joined.
    </p>
  );
}
