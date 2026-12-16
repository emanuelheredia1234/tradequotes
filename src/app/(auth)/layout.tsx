import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/ui/logo";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 pb-8 pt-10 sm:justify-center sm:py-12">
      <Link href="/" aria-label="TradeQuotes home" className="rounded-lg">
        <Logo />
      </Link>
      <main className="mt-7 w-full max-w-md">{children}</main>
      <nav aria-label="Legal" className="mt-8 flex gap-5 text-sm text-muted">
        <Link href="/privacy" className="hover:text-ink">
          Privacy
        </Link>
        <Link href="/terms" className="hover:text-ink">
          Terms
        </Link>
      </nav>
    </div>
  );
}
