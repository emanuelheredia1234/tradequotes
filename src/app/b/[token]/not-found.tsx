import { LinkNotValid } from "@/components/public/link-not-valid";

export default function BookingNotFound() {
  return <LinkNotValid title="This appointment link is not valid" text="It may have been copied only in part. Open the link in your confirmation email again, or reply to that email for help." />;
}
