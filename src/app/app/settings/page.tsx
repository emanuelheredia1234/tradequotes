import { redirect } from "next/navigation";

/** The settings section opens on its first page. */
export default function SettingsIndex() {
  redirect("/app/settings/business");
}
