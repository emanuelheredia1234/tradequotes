import type { Metadata } from "next";
import { SocialSettings } from "@/components/social/social-settings";
import { requireBusiness } from "@/server/auth/current";
import { socialSettings } from "@/server/campaigns/dashboard";

export const metadata: Metadata = { title: "Social accounts" };
export const dynamic = "force-dynamic";

export default async function SocialSettingsPage(props: PageProps<"/app/settings/social">) {
  const { business } = await requireBusiness("/app/settings/social");
  const { connected } = await props.searchParams;
  // Back from the connect page the page syncs itself, so it can tell the contractor what changed.
  const view = await socialSettings(business, { sync: connected === "1" ? "never" : "if_stale" });
  return <SocialSettings view={view} />;
}
