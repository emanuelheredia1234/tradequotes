"use client";

import { LinkTabs, type TabLink } from "@/components/ui/tabs";

const TABS: readonly TabLink[] = [
  { href: "/app/ads", label: "Your ads", exact: true },
  { href: "/app/ads/posts", label: "Scheduled and posted" },
  { href: "/app/ads/results", label: "Results" },
];

/** The three views of the ads section. */
export function AdsTabs() {
  return (
    <div className="mb-6 border-b border-line pb-3">
      <LinkTabs tabs={TABS} label="Ads sections" />
    </div>
  );
}
