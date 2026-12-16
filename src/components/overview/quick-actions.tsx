import { ImagePlus, Megaphone } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";

/** The three things a contractor does most from the overview, one tap each. */
export function QuickActions({ quoteUrl }: { quoteUrl: string }) {
  return (
    <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
      <CopyButton value={quoteUrl} label="Copy quote link" copiedLabel="Link copied" variant="primary" size="md" />
      <LinkButton href="/app/ads" variant="secondary" icon={<Megaphone className="size-4" aria-hidden="true" />}>
        Make new ads
      </LinkButton>
      <LinkButton href="/app/onboarding/photos" variant="secondary" icon={<ImagePlus className="size-4" aria-hidden="true" />}>
        Add photos
      </LinkButton>
    </div>
  );
}
