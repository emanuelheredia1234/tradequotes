"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { LinkTabs, type TabLink } from "@/components/ui/tabs";

export const SETTINGS_TABS: readonly TabLink[] = [
  { href: "/app/settings/business", label: "Business" },
  { href: "/app/settings/brand", label: "Brand" },
  { href: "/app/settings/reviews", label: "Reviews and offers" },
  { href: "/app/settings/services", label: "Services and prices" },
  { href: "/app/settings/estimates", label: "Estimates" },
  { href: "/app/settings/booking", label: "Booking" },
  { href: "/app/settings/form", label: "Quote form" },
  { href: "/app/settings/social", label: "Social accounts" },
  { href: "/app/settings/notifications", label: "Notifications" },
  { href: "/app/settings/account", label: "Account" },
];

/**
 * The settings sections. On phones the row scrolls sideways, so the current
 * section is scrolled into view; from tablet width up the row wraps instead.
 */
export function SettingsTabs() {
  const pathname = usePathname();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const active = ref.current?.querySelector<HTMLElement>('[aria-current="page"]');
    active?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [pathname]);

  return (
    <div ref={ref} className="mb-6 border-b border-line pb-3">
      <LinkTabs tabs={SETTINGS_TABS} label="Settings sections" className="sm:flex-wrap" />
    </div>
  );
}
