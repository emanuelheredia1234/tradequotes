import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { CheckCircle2 } from "lucide-react";
import type { LeadSubmission } from "@/lib/api";
import { APP_NAME } from "@/lib/defaults";
import { getBusinessBySlug } from "@/server/businesses/service";
import { quoteFormConfig } from "@/server/businesses/public";
import { appUrl } from "@/server/env";
import { brandStyle } from "@/components/public/brand-theme";
import { CallButton, PublicFooter, PublicHeader, RatingLine, ReviewList, ServiceArea, TrustBadges, WorkGallery } from "@/components/public/business";
import { NextSteps } from "@/components/public/next-steps";
import { QuoteForm } from "@/components/public/quote/quote-form";

export const dynamic = "force-dynamic";

// Metadata and the page ask for the same business; load it once per request.
const loadConfig = cache(async (slug: string) => {
  const business = await getBusinessBySlug(slug);
  return business ? quoteFormConfig(business) : null;
});

type Search = Record<string, string | string[] | undefined>;

function param(search: Search, key: string, max: number): string | undefined {
  const value = search[key];
  const first = Array.isArray(value) ? value[0] : value;
  const trimmed = first?.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

export async function generateMetadata(props: PageProps<"/q/[slug]">): Promise<Metadata> {
  const { slug } = await props.params;
  const config = await loadConfig(slug);
  if (!config) return { title: "Quote page not found", robots: { index: false } };
  const { business } = config;
  const place = [business.city, business.region].filter(Boolean).join(", ");
  const title = `Get an estimate from ${business.name}`;
  const description = [business.tagline || `${business.tradeName} in ${place || "your area"}.`, config.subhead].filter(Boolean).join(" ");
  const image = business.logoUrl ?? business.photos[0]?.url ?? null;
  return {
    title: { absolute: title },
    description,
    openGraph: {
      title,
      description,
      type: "website",
      siteName: business.name,
      ...(image ? { images: [{ url: appUrl() + image }] } : {}),
    },
    twitter: {
      card: image && !business.logoUrl ? "summary_large_image" : "summary",
      title,
      description,
    },
  };
}

export default async function QuotePage(props: PageProps<"/q/[slug]">) {
  const { slug } = await props.params;
  const search = await props.searchParams;
  const config = await loadConfig(slug);
  if (!config) notFound();

  const { business } = config;
  const embedded = param(search, "embed", 4) === "1";
  const src = param(search, "src", 32) ?? null;
  const utm: LeadSubmission["utm"] = {};
  for (const key of ["source", "medium", "campaign", "content"] as const) {
    const value = param(search, `utm_${key}`, key === "source" || key === "medium" ? 80 : 120);
    if (value) utm[key] = value;
  }
  const style = brandStyle(business.colors);

  if (embedded) {
    return (
      <div style={style} className="bg-transparent p-1">
        <QuoteForm config={config} embedded src={src} utm={utm} />
      </div>
    );
  }

  if (param(search, "sent", 2) === "1") {
    return (
      <div style={style} className="flex min-h-dvh flex-col">
        <PublicHeader business={business} />
        <main className="mx-auto w-full max-w-lg flex-1 px-4 py-12">
          <div className="rounded-(--radius-card) border border-line bg-surface p-6 text-center shadow-card sm:p-8">
            <CheckCircle2 className="mx-auto size-12 text-(--brand-ink)" aria-hidden="true" />
            <h1 className="mt-4 text-2xl font-extrabold tracking-tight text-ink">Thank you</h1>
            <p className="mt-2 text-[15px] leading-relaxed text-muted">{business.name} has your request.</p>
            {business.phone ? (
              <div className="mt-6 flex justify-center">
                <CallButton phone={business.phone} label={`Call ${business.name}`} />
              </div>
            ) : null}
          </div>
        </main>
        <PublicFooter business={business} note={`Quote form for ${business.name} by ${APP_NAME}`} />
      </div>
    );
  }

  const showGallery = config.showGallery !== false && business.photos.length > 0;
  const showReviews = config.showReviews !== false && business.reviews.length > 0;

  return (
    <div style={style} className="flex min-h-dvh flex-col">
      <PublicHeader business={business} />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 pb-6 pt-5 sm:px-6 lg:pt-10">
        <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <div className="min-w-0">
            <h1 className="text-2xl leading-tight font-extrabold tracking-tight text-balance text-ink sm:text-[32px]">{config.headline}</h1>
            <p className="mt-1.5 text-[15px] text-muted sm:text-base">{config.subhead}</p>
            {business.rating || business.badges.length ? (
              <div className="mt-3 space-y-2.5">
                {business.rating ? <RatingLine rating={business.rating} /> : null}
                <TrustBadges badges={business.badges} className="hidden sm:flex" />
              </div>
            ) : null}
            <div className="mt-5">
              <QuoteForm config={config} embedded={false} src={src} utm={utm} />
            </div>
            <TrustBadges badges={business.badges} className="mt-5 sm:hidden" />
          </div>

          <aside className="min-w-0 space-y-6 lg:pt-1">
            <NextSteps ownerName={business.ownerName} businessName={business.name} bookingEnabled={config.bookingEnabled ?? false} />
            {showGallery ? (
              <section aria-labelledby="work-title">
                <h2 id="work-title" className="mb-3 text-base font-bold text-ink">
                  Recent work
                </h2>
                <WorkGallery photos={business.photos} businessName={business.name} />
              </section>
            ) : null}
            {showReviews ? (
              <section aria-labelledby="reviews-title">
                <h2 id="reviews-title" className="mb-3 text-base font-bold text-ink">
                  What customers say
                </h2>
                <ReviewList reviews={business.reviews} />
              </section>
            ) : null}
            {business.about ? (
              <section aria-labelledby="about-title" className="rounded-(--radius-card) border border-line bg-surface p-5">
                <h2 id="about-title" className="text-base font-bold text-ink">
                  About {business.name}
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-ink-2">{business.about}</p>
                <div className="mt-3">
                  <ServiceArea business={business} />
                </div>
              </section>
            ) : null}
          </aside>
        </div>
      </main>
      <PublicFooter business={business} note={`Quote form for ${business.name} by ${APP_NAME}`} />
    </div>
  );
}
