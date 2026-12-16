import { Link2Off } from "lucide-react";

/** Polite dead end for a capability link that no longer opens anything. */
export function LinkNotValid({ title, text }: { title: string; text: string }) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="w-full max-w-md rounded-(--radius-card) border border-line bg-surface p-6 text-center shadow-card sm:p-8">
        <Link2Off className="mx-auto size-10 text-muted" aria-hidden="true" />
        <h1 className="mt-4 text-xl font-extrabold tracking-tight text-ink">{title}</h1>
        <p className="mt-2 text-[15px] leading-relaxed text-muted">{text}</p>
      </div>
    </main>
  );
}
