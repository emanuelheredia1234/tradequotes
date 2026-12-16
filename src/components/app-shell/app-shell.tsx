import Link from "next/link";
import type { ReactNode } from "react";
import { Logo, LogoMark } from "@/components/ui/logo";
import { cn } from "@/lib/cn";
import { BottomTabs, SidebarNav } from "./nav";
import { UserMenu } from "./user-menu";

interface Props {
  /** Null until first-run setup is finished; the shell then shows no navigation, since every section needs a business. */
  businessName: string | null;
  user: { name: string; email: string };
  children: ReactNode;
}

/**
 * Frame of the signed-in app: a sidebar on wide screens; on phones a slim top
 * bar and a tab bar at the bottom.
 */
export function AppShell({ businessName, user, children }: Props) {
  const hasBusiness = businessName !== null;

  return (
    <div className="min-h-dvh lg:flex">
      {/* Keyboard users would otherwise tab through the whole navigation on every page. */}
      <a
        href="#main"
        className="sr-only z-50 rounded-(--radius-control) bg-ink px-4 py-3 text-sm font-semibold text-white focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>
      {hasBusiness ? (
        <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-line bg-surface lg:flex">
          <div className="px-5 pb-4 pt-5">
            <Link href="/app" aria-label="Overview" className="inline-flex rounded-lg">
              <Logo />
            </Link>
          </div>
          <div className="mx-3 rounded-(--radius-control) bg-paper px-3 py-2.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-faint">Business</p>
            <p className="mt-0.5 line-clamp-2 text-sm font-bold leading-snug text-ink">{businessName}</p>
          </div>
          <div className="mt-4 flex-1 overflow-y-auto px-3">
            <SidebarNav />
          </div>
          <div className="border-t border-line p-3">
            <UserMenu name={user.name} email={user.email} variant="row" />
          </div>
        </aside>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className={cn("sticky top-0 z-30 border-b border-line bg-paper/90 backdrop-blur", hasBusiness && "lg:hidden")}>
          <div className="container-page flex h-14 items-center justify-between gap-3">
            {hasBusiness ? (
              <Link href="/app" className="flex min-w-0 items-center gap-2.5 rounded-lg">
                <LogoMark className="shrink-0" />
                <span className="truncate text-base font-bold tracking-tight text-ink">{businessName}</span>
              </Link>
            ) : (
              <Logo />
            )}
            <UserMenu name={user.name} email={user.email} variant="avatar" />
          </div>
        </header>

        {/* The bottom padding keeps the last element clear of the tab bar on phones. */}
        <main id="main" tabIndex={-1} className={cn("container-page flex-1 py-6 outline-none lg:py-9", hasBusiness ? "pb-28 lg:pb-12" : "pb-12")}>{children}</main>
      </div>

      {hasBusiness ? <BottomTabs /> : null}
    </div>
  );
}
