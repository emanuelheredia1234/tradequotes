import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/ui/logo";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 pb-8 pt-8 sm:justify-center sm:py-12">
      <Link href="/" aria-label="TradeQuotes home" className="inline-flex min-h-11 items-center rounded-lg">
        <Logo />
      </Link>
      <main className="mt-5 w-full max-w-md">{children}</main>
      <nav aria-label="Legal" className="mt-6 flex gap-3 text-sm text-muted">
        <Link href="/privacy" className="inline-flex min-h-11 items-center px-2 hover:text-ink">
          Privacy
        </Link>
        <Link href="/terms" className="inline-flex min-h-11 items-center px-2 hover:text-ink">
          Terms
        </Link>
      </nav>
    </div>
  );
}
