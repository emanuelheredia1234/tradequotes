import { SearchX } from "lucide-react";

export default function QuotePageNotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="w-full max-w-md rounded-(--radius-card) border border-line bg-surface p-6 text-center shadow-card sm:p-8">
        <SearchX className="mx-auto size-10 text-muted" aria-hidden="true" />
        <h1 className="mt-4 text-xl font-extrabold tracking-tight text-ink">This quote page is not available</h1>
        <p className="mt-2 text-[15px] leading-relaxed text-muted">
          The link may be mistyped, or the business may have moved its quote page. Check the address, or ask the business for its current link.
        </p>
      </div>
    </main>
  );
}
