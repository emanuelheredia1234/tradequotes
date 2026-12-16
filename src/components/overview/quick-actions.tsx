import { ImagePlus, Megaphone } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";

/**
 * The three things a contractor does most from the overview, one tap each.
 * While the setup checklist is shown its "Continue setup" is the screen's one
 * main action, so copying the link steps back to a plain button.
 */
export function QuickActions({ quoteUrl, primary }: { quoteUrl: string; primary: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
      <CopyButton value={quoteUrl} label="Copy quote link" copiedLabel="Link copied" variant={primary ? "primary" : "secondary"} size="md" />
      <LinkButton href="/app/ads" variant="secondary" icon={<Megaphone className="size-4" aria-hidden="true" />}>
        Make new ads
      </LinkButton>
      <LinkButton href="/app/onboarding/photos" variant="secondary" icon={<ImagePlus className="size-4" aria-hidden="true" />}>
        Add photos
      </LinkButton>
    </div>
  );
}
