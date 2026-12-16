import Link from "next/link";
import { LinkButton } from "@/components/ui/button";
import { Logo, LogoMark } from "@/components/ui/logo";

const SECTIONS = [
  { href: "/#how", label: "How it works" },
  { href: "/#features", label: "Features" },
  { href: "/#faq", label: "FAQ" },
];

/** Sticky header of the public pages. The one orange button on screen is always the way to sign up. */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-line/70 bg-paper/85 backdrop-blur-md">
      <div className="container-page flex h-16 items-center justify-between gap-3">
        <Link href="/" aria-label="TradeQuotes home" className="inline-flex min-h-11 shrink-0 items-center rounded-lg">
          {/* The smallest phones have room for the mark and both buttons, not the full word mark. */}
          <LogoMark className="min-[360px]:hidden" />
          <Logo className="max-[359px]:hidden" />
        </Link>
        <nav aria-label="Sections" className="hidden items-center gap-7 text-[15px] font-medium text-ink-2 md:flex">
          {SECTIONS.map((section) => (
            <Link key={section.href} href={section.href} className="hover:text-ink">
              {section.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-1 sm:gap-2">
          <LinkButton href="/login" variant="ghost" size="sm" className="h-11 px-2.5 sm:px-3.5 sm:text-[15px]">
            Sign in
          </LinkButton>
          <LinkButton href="/signup" size="sm" className="h-11 sm:px-4 sm:text-[15px]">
            Start free
          </LinkButton>
        </div>
      </div>
    </header>
  );
}
