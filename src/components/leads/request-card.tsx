import type { ReactNode } from "react";
import { MapPin } from "lucide-react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import type { LeadDetail } from "@/lib/dto/leads";
import { PhotoGrid } from "./photo-grid";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 py-2.5 sm:grid-cols-[11rem_1fr] sm:gap-4">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-[15px] text-ink">{children}</dd>
    </div>
  );
}

/** What the customer asked for, in their own answers and words. */
export function RequestCard({ lead }: { lead: LeadDetail }) {
  const place = lead.address ?? (lead.postalCode ? `ZIP ${lead.postalCode}` : null);
  return (
    <Card>
      <CardHeader title="The request" description={`Received ${lead.receivedLabel}`} />
      <CardBody className="space-y-4">
        <dl className="divide-y divide-line">
          <Row label="Service">
            <span className="font-semibold">{lead.serviceName}</span>
          </Row>
          {lead.answers.map((answer) => (
            <Row key={answer.label} label={answer.label}>
              {answer.display}
            </Row>
          ))}
          <Row label="When">{lead.timingLabel}</Row>
          {place ? (
            <Row label="Where">
              {lead.mapsUrl ? (
                <a href={lead.mapsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 underline decoration-line-strong underline-offset-4 hover:decoration-ink">
                  <MapPin className="size-4 text-muted" aria-hidden="true" />
                  {place}
                  <span className="sr-only"> (opens a map in a new tab)</span>
                </a>
              ) : (
                place
              )}
            </Row>
          ) : null}
          <Row label="Came from">
            {lead.sourceLabel}
            {lead.sourceDetail ? <span className="block text-sm text-muted">{lead.sourceDetail}</span> : null}
          </Row>
        </dl>
        {lead.description ? (
          <div>
            <h3 className="text-sm font-bold text-ink">In their words</h3>
            <blockquote className="mt-1.5 whitespace-pre-line rounded-(--radius-control) border-l-4 border-line-strong bg-paper px-4 py-3 text-[15px] leading-relaxed text-ink-2">{lead.description}</blockquote>
          </div>
        ) : null}
        {lead.photos.length ? (
          <div>
            <h3 className="text-sm font-bold text-ink">Their photos</h3>
            <p className="mb-2 text-sm text-muted">Private. Only you can see these, and they are never used in ads.</p>
            <PhotoGrid photos={lead.photos} />
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
