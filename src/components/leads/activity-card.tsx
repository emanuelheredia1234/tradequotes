"use client";

import { useRef, useState } from "react";
import { ChevronRight, Mail } from "lucide-react";
import { Badge, Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/progress";
import { api, errorText } from "@/lib/client/api";
import type { ActivityEmail, ActivityItem, EmailPreview } from "@/lib/dto/leads";

/**
 * Links are switched off inside the preview: one tap on the customer's
 * unsubscribe or booking link would act for the customer.
 */
const PREVIEW_STYLE = "<style>a{pointer-events:none!important;cursor:default!important}</style>";

type OpenEmail = ActivityEmail & { title: string; atLabel: string };

function EmailDialog({ email, preview, error, onClose }: { email: OpenEmail | null; preview: EmailPreview | null; error: string | null; onClose: () => void }) {
  return (
    <Dialog open={email !== null} onClose={onClose} title={email?.subject ?? "Email"} description={email ? `${email.title} · ${email.atLabel}` : undefined} size="lg">
      {email ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
            <span>To {email.to}</span>
            <Badge tone={email.statusTone}>{email.statusLabel}</Badge>
          </div>
          {email.note ? <Notice tone={email.statusTone === "danger" ? "danger" : "neutral"}>{email.note}</Notice> : null}
          <div aria-live="polite">
            {error ? (
              <Notice tone="danger">{error}</Notice>
            ) : preview ? (
              <iframe
                title={`Email: ${preview.subject}`}
                // No permissions at all: stored HTML runs no script and cannot reach this page.
                sandbox=""
                srcDoc={PREVIEW_STYLE + preview.html}
                className="h-[60dvh] w-full rounded-(--radius-control) border border-line bg-white"
              />
            ) : (
              <Skeleton className="h-[60dvh] w-full" />
            )}
          </div>
          <p className="text-xs text-muted">Links are turned off in this preview.</p>
        </div>
      ) : null}
    </Dialog>
  );
}

/** What happened to the request, newest first. Emails open in a preview. */
export function ActivityCard({ leadId, items }: { leadId: string; items: ActivityItem[] }) {
  const [openEmail, setOpenEmail] = useState<OpenEmail | null>(null);
  const [preview, setPreview] = useState<EmailPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  function show(email: OpenEmail) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setOpenEmail(email);
    setPreview(null);
    setError(null);
    api<{ email: EmailPreview }>(`/api/app/leads/${leadId}/emails/${email.id}`, { signal: controller.signal })
      .then((data) => setPreview(data.email))
      .catch((err: unknown) => {
        if (!(err instanceof DOMException && err.name === "AbortError")) setError(errorText(err));
      });
  }

  function hide() {
    request.current?.abort();
    setOpenEmail(null);
  }
  return (
    <Card>
      <CardHeader title="Activity" description="Everything that happened with this request, and every email sent about it." />
      <CardBody className="px-0 py-0">
        {items.length === 0 ? (
          <p className="px-5 py-6 text-[15px] text-muted">Nothing has happened yet. Emails and the customer&apos;s visits to the estimate show up here.</p>
        ) : (
          <ol className="divide-y divide-line">
            {items.map((item) => (
              <li key={item.key}>
                {item.email ? (
                  <button
                    type="button"
                    onClick={() => item.email && show({ ...item.email, title: item.title, atLabel: item.atLabel })}
                    className="flex w-full items-start gap-3 px-5 py-3.5 text-left transition-colors hover:bg-paper focus-visible:bg-paper focus-visible:outline-none"
                  >
                    <Mail className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-[15px] font-semibold text-ink">{item.title}</span>
                        <Badge tone={item.email.statusTone}>{item.email.statusLabel}</Badge>
                      </span>
                      <span className="mt-0.5 block truncate text-sm text-ink-2">{item.email.subject}</span>
                      <span className="block text-xs text-muted">{item.atLabel}</span>
                    </span>
                    <ChevronRight className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden="true" />
                  </button>
                ) : (
                  <div className="flex items-start gap-3 px-5 py-3.5">
                    <span className="mt-2 size-1.5 shrink-0 rounded-full bg-line-strong" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-medium text-ink">{item.title}</span>
                      {item.detail ? <span className="block text-sm text-ink-2">{item.detail}</span> : null}
                      <span className="block text-xs text-muted">{item.atLabel}</span>
                    </span>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </CardBody>
      <EmailDialog email={openEmail} preview={preview} error={error} onClose={hide} />
    </Card>
  );
}
