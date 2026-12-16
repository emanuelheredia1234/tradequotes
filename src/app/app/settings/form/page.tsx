import type { Metadata } from "next";
import { QuoteFormSettings } from "@/components/settings/quote-form-settings";
import { ShareTools } from "@/components/settings/share-tools";
import { requireBusiness } from "@/server/auth/current";
import { quoteDisplayUrl, quotePath, quoteUrl } from "@/server/businesses/service";
import { bioLinks, embedSnippet, formPlaceholders, sectionData } from "@/server/settings/profile";

export const metadata: Metadata = { title: "Quote form" };
export const dynamic = "force-dynamic";

export default async function QuoteFormSettingsPage() {
  const { business } = await requireBusiness("/app/settings/form");
  const [placeholders, links] = await Promise.all([formPlaceholders(business), bioLinks(business)]);
  return (
    <div className="max-w-3xl space-y-8">
      <section aria-labelledby="form-heading" className="space-y-4">
        <h2 id="form-heading" className="text-lg font-bold tracking-tight text-ink">
          The form
        </h2>
        <QuoteFormSettings initial={sectionData(business).form} placeholders={placeholders} quotePath={quotePath(business)} />
      </section>
      <section aria-labelledby="share-heading" className="space-y-4">
        <div>
          <h2 id="share-heading" className="text-lg font-bold tracking-tight text-ink">
            Share it
          </h2>
          <p className="mt-0.5 text-sm text-muted">Every way in leads to the same form, and each request shows where it came from.</p>
        </div>
        <ShareTools quoteUrl={quoteUrl(business)} quoteDisplayUrl={quoteDisplayUrl(business)} embedSnippet={embedSnippet(business)} bioLinks={links} />
      </section>
    </div>
  );
}
