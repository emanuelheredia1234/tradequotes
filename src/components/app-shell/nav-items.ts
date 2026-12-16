import { CalendarCheck, Inbox, LayoutDashboard, Megaphone, Settings, type LucideIcon } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

/** The five sections of the dashboard, in the order a request moves through them. */
export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/app", label: "Overview", icon: LayoutDashboard },
  { href: "/app/leads", label: "Requests", icon: Inbox },
  { href: "/app/jobs", label: "Jobs", icon: CalendarCheck },
  { href: "/app/ads", label: "Ads", icon: Megaphone },
  { href: "/app/settings", label: "Settings", icon: Settings },
];

/** Overview owns only the dashboard root; every other section also owns the pages beneath it. */
export function isActive(href: string, pathname: string): boolean {
  if (href === "/app") return pathname === "/app";
  return pathname === href || pathname.startsWith(`${href}/`);
}
