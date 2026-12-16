import Link from "next/link";
import { Logo } from "@/components/ui/logo";

const LINKS = [
  { href: "/login", label: "Sign in" },
  { href: "/signup", label: "Start free" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-line bg-surface">
      <div className="container-page flex flex-col gap-6 py-10 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Logo />
          <p className="mt-3 max-w-xs text-sm leading-relaxed text-muted">Ads from your job photos, instant estimates from your prices, and visits booked online.</p>
        </div>
        <nav aria-label="Footer">
          <ul className="-mx-2 flex flex-wrap gap-x-3 text-[15px] font-medium text-ink-2">
            {LINKS.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className="inline-flex min-h-11 items-center px-2 hover:text-ink hover:underline hover:underline-offset-4">
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </footer>
  );
}
