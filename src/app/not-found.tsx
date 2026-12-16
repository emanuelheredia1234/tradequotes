import type { Metadata } from "next";
import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { Logo } from "@/components/ui/logo";

export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false },
};

/** Shown for any address that does not exist, including expired or mistyped links from emails. */
export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 py-16 text-center">
      <Link href="/" aria-label="Home" className="mb-10 rounded-lg">
        <Logo />
      </Link>
      <p className="text-sm font-semibold uppercase tracking-wider text-muted">Page not found</p>
      <h1 className="mt-2 max-w-md text-balance text-2xl font-extrabold tracking-tight text-ink sm:text-3xl">This link does not lead anywhere</h1>
      <p className="mt-3 max-w-md text-[15px] leading-relaxed text-muted">
        It may have been typed or copied incompletely, or it is no longer in use. If you got it from a business, ask them to send it again.
      </p>
      <Link href="/" className={buttonClass({ variant: "secondary", className: "mt-8" })}>
        Go to the home page
      </Link>
    </main>
  );
}
