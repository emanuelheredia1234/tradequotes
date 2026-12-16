import { BadgeCheck, MapPin, Phone, Star } from "lucide-react";
import type { ReactNode } from "react";
import type { PublicBusiness } from "@/lib/api";
import { APP_NAME } from "@/lib/defaults";
import { cn } from "@/lib/cn";
import { formatPhone, telHref } from "@/lib/format";

const SOURCE_NAMES: Record<string, string> = {
  google: "Google",
  facebook: "Facebook",
  yelp: "Yelp",
  houzz: "Houzz",
  angi: "Angi",
  nextdoor: "Nextdoor",
};

function sourceName(source: string): string | null {
  return SOURCE_NAMES[source.toLowerCase()] ?? null;
}

/** Five stars filled to the rating, with the number spelled out for screen readers. */
export function Stars({ value, className }: { value: number; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-0.5", className)} role="img" aria-label={`${value.toFixed(1)} out of 5 stars`}>
      {[0, 1, 2, 3, 4].map((i) => {
        const fill = Math.max(0, Math.min(1, value - i));
        return (
          <span key={i} className="relative inline-block size-4">
            <Star className="absolute inset-0 size-4 text-line-strong" fill="currentColor" strokeWidth={0} aria-hidden="true" />
            <span className="absolute inset-0 overflow-hidden" style={{ width: `${fill * 100}%` }}>
              <Star className="size-4 text-amber-500" fill="currentColor" strokeWidth={0} aria-hidden="true" />
            </span>
          </span>
        );
      })}
    </span>
  );
}

export function RatingLine({ rating, className }: { rating: NonNullable<PublicBusiness["rating"]>; className?: string }) {
  const source = sourceName(rating.source);
  return (
    <p className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-2", className)}>
      <Stars value={rating.value} />
      <span>
        <span className="font-bold text-ink">{rating.value.toFixed(1)}</span> from {rating.count.toLocaleString("en-US")} {source ? `${source} reviews` : "reviews"}
      </span>
    </p>
  );
}

export function BusinessMark({ business, size = "md" }: { business: Pick<PublicBusiness, "name" | "logoUrl">; size?: "sm" | "md" }) {
  if (business.logoUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- the logo is already stored at display size.
      <img src={business.logoUrl} alt={business.name} className={cn("w-auto max-w-[200px] object-contain", size === "sm" ? "h-8" : "h-11")} />
    );
  }
  const initials = business.name
    .split(/[\s&]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");
  return (
    <span className="inline-flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden="true"
        className={cn("flex shrink-0 items-center justify-center rounded-xl bg-(--brand) font-extrabold text-(--on-brand)", size === "sm" ? "size-8 text-xs" : "size-11 text-sm")}
      >
        {initials}
      </span>
      <span className={cn("truncate font-extrabold tracking-tight text-ink", size === "sm" ? "text-base" : "text-lg")}>{business.name}</span>
    </span>
  );
}

export function CallButton({ phone, label = "Call", className }: { phone: string | null; label?: string; className?: string }) {
  const href = telHref(phone);
  if (!href) return null;
  return (
    <a
      href={href}
      className={cn(
        "inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-(--radius-control) border border-line-strong bg-surface px-4 text-[15px] font-semibold text-ink hover:bg-sunken",
        className,
      )}
    >
      <Phone className="size-4 text-(--brand-ink)" aria-hidden="true" />
      {label}
      <span className="sr-only"> {formatPhone(phone)}</span>
    </a>
  );
}

/** Slim top bar of every public page: who this is, and a way to call them. */
export function PublicHeader({ business, embedded }: { business: PublicBusiness; embedded?: boolean }) {
  if (embedded) return null;
  return (
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <BusinessMark business={business} size="sm" />
        <CallButton phone={business.phone} />
      </div>
    </header>
  );
}

/** Small print: the licence line where the contractor has one, and who runs the page. */
export function PublicFooter({ business, note }: { business: Pick<PublicBusiness, "name" | "licenseLine">; note?: string }) {
  return (
    <footer className="mx-auto max-w-6xl space-y-1 px-4 pb-10 pt-8 text-center text-xs leading-relaxed text-muted sm:px-6">
      {business.licenseLine ? <p>{business.licenseLine}</p> : null}
      <p>{note ?? `Sent for ${business.name} by ${APP_NAME}`}</p>
    </footer>
  );
}

export function TrustBadges({ badges, className }: { badges: string[]; className?: string }) {
  if (!badges.length) return null;
  return (
    <ul className={cn("flex flex-wrap gap-2", className)}>
      {badges.map((badge) => (
        <li key={badge} className="inline-flex items-center gap-1.5 rounded-full bg-(--brand-soft) px-3 py-1 text-[13px] font-semibold text-(--brand-ink)">
          <BadgeCheck className="size-4" aria-hidden="true" />
          {badge}
        </li>
      ))}
    </ul>
  );
}

export function ServiceArea({ business }: { business: Pick<PublicBusiness, "city" | "region"> }) {
  const place = [business.city, business.region].filter(Boolean).join(", ");
  if (!place) return null;
  return (
    <p className="flex items-center gap-1.5 text-sm text-muted">
      <MapPin className="size-4 shrink-0" aria-hidden="true" />
      {place}
    </p>
  );
}

/** Real reviews the contractor provided, quoted word for word. */
export function ReviewList({ reviews, className }: { reviews: PublicBusiness["reviews"]; className?: string }) {
  if (!reviews.length) return null;
  return (
    <ul className={cn("space-y-3", className)}>
      {reviews.map((review) => {
        const source = sourceName(review.source);
        return (
          <li key={review.author + review.text.slice(0, 24)} className="rounded-(--radius-card) border border-line bg-surface p-4">
            <Stars value={review.rating} />
            {/* Reviews are quoted as written, in any language: dir="auto" lays right-to-left text out the right way. */}
            <blockquote dir="auto" className="mt-2 text-[15px] leading-relaxed break-words text-ink">
              &ldquo;{review.text}&rdquo;
            </blockquote>
            <p className="mt-2 text-sm font-semibold break-words text-ink-2">
              <bdi>{review.author}</bdi>
              {source ? <span className="font-normal text-muted"> · on {source}</span> : null}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** Recent finished jobs. Thumbnails are small and lazy, so they never slow the form down. */
export function WorkGallery({ photos, businessName, className, limit = 6 }: { photos: PublicBusiness["photos"]; businessName: string; className?: string; limit?: number }) {
  const shown = photos.slice(0, limit);
  if (!shown.length) return null;
  return (
    <ul className={cn("grid grid-cols-3 gap-2", className)}>
      {shown.map((photo, index) => (
        <li key={photo.url} className="overflow-hidden rounded-xl bg-sunken">
          {/* eslint-disable-next-line @next/next/no-img-element -- thumbnails are pre-sized by the media route. */}
          <img
            src={photo.thumbUrl}
            alt={photo.caption || `Recent work by ${businessName}, photo ${index + 1}`}
            loading="lazy"
            decoding="async"
            width={320}
            height={320}
            className="aspect-square size-full object-cover"
          />
        </li>
      ))}
    </ul>
  );
}

/** Call-now block for urgent work: a big tap target with the number written out. */
export function UrgentCall({ business, title, children }: { business: Pick<PublicBusiness, "name" | "phone">; title: string; children?: ReactNode }) {
  const href = telHref(business.phone);
  if (!href) return null;
  return (
    <div className="rounded-(--radius-card) border border-(--brand-ink)/25 bg-(--brand-soft) p-4">
      <p className="font-bold text-ink">{title}</p>
      {children ? <p className="mt-0.5 text-sm text-ink-2">{children}</p> : null}
      <a href={href} className="mt-3 flex h-14 w-full items-center justify-center gap-2 rounded-(--radius-control) bg-(--brand) px-5 text-base font-bold text-(--on-brand) hover:bg-(--brand-strong)">
        <Phone className="size-5" aria-hidden="true" />
        Call {formatPhone(business.phone)}
      </a>
    </div>
  );
}
