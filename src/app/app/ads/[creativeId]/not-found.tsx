import { SearchX } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";

export default function AdNotFound() {
  return (
    <div className="mx-auto max-w-2xl">
      <Card>
        <EmptyState icon={<SearchX className="size-6" aria-hidden="true" />} title="That ad was not found" action={<LinkButton href="/app/ads">See your ads</LinkButton>}>
          It may have been made for another business, or the link is incomplete.
        </EmptyState>
      </Card>
    </div>
  );
}
