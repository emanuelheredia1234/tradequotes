import type { Metadata } from "next";
import { NotificationsForm } from "@/components/settings/notifications-form";
import { requireBusiness } from "@/server/auth/current";
import { sectionData } from "@/server/settings/profile";

export const metadata: Metadata = { title: "Notifications" };
export const dynamic = "force-dynamic";

export default async function NotificationsSettingsPage() {
  const { user, business } = await requireBusiness("/app/settings/notifications");
  const always = [{ email: user.email, label: "You" }];
  // The reply-to address set under Business gets them too (see contractorRecipients).
  if (business.email && business.email.toLowerCase() !== user.email.toLowerCase()) always.push({ email: business.email, label: "Business email" });
  return <NotificationsForm initial={sectionData(business).notifications} always={always} />;
}
