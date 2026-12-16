import { TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/card";
import { LEAD_STATUS } from "@/lib/labels";
import type { LeadStatus } from "@/lib/types";

export function LeadStatusBadge({ status }: { status: LeadStatus }) {
  const meta = LEAD_STATUS[status];
  return <Badge tone={meta.tone}>{meta.label}</Badge>;
}

/** Possible safety emergency: worded as well as coloured, so it never depends on colour alone. */
export function EmergencyBadge() {
  return (
    <Badge tone="danger">
      <TriangleAlert className="size-3.5" aria-hidden="true" />
      Emergency
    </Badge>
  );
}

/** Marks a request the contractor has not opened yet. */
export function NewBadge() {
  return (
    <Badge tone="brand">
      <span className="size-1.5 rounded-full bg-(--brand)" aria-hidden="true" />
      New
    </Badge>
  );
}
