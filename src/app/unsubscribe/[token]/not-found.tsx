import { LinkNotValid } from "@/components/public/link-not-valid";

export default function UnsubscribeNotFound() {
  return (
    <LinkNotValid
      title="This link is no longer valid"
      text="It may have been copied only in part. Use the unsubscribe link at the bottom of the most recent email, or reply to that email and ask to be taken off the list."
    />
  );
}
