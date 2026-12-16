import { SearchX } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";

export default function LeadNotFound() {
  return (
    <Card className="mx-auto max-w-xl">
      <EmptyState icon={<SearchX className="size-6" aria-hidden="true" />} title="This request is not here" action={<LinkButton href="/app/leads">Back to your leads</LinkButton>}>
        The link may be old or meant for another account.
      </EmptyState>
    </Card>
  );
}
