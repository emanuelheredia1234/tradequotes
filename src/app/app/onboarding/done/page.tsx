import type { Metadata } from "next";
import Link from "next/link";
import { Bell, Download, ExternalLink, Inbox, LayoutDashboard, Send } from "lucide-react";
import { SetupFrame } from "@/components/onboarding/setup-frame";
import { setupStepPath } from "@/components/onboarding/types";
import { buttonClass, LinkButton } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { requireBusiness } from "@/server/auth/current";
import { quoteDisplayUrl, quotePath, quoteUrl } from "@/server/businesses/service";
import { setupProgress } from "@/server/onboarding/progress";

export const metadata: Metadata = { title: "You are set up" };
export const dynamic = "force-dynamic";

const QR = "/api/app/share/qr";

export default async function SetupDonePage() {
  const { user, business } = await requireBusiness("/app/onboarding/done");
  const progress = await setupProgress(business);
  const left = progress.steps.filter((step) => !step.done && !step.optional);
  const url = quoteUrl(business);
  const display = quoteDisplayUrl(business);
  const alerts = business.settings.notifications.newLead;

  return (
    <SetupFrame current="done" progress={progress}>
      <header className="mb-6">
        <h1 className="text-[26px] font-extrabold leading-tight tracking-tight text-ink sm:text-3xl">{progress.finished ? "You are ready for customers" : "Your quote page is live"}</h1>
        <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-muted">
          Customers who open your quote page get an instant estimate from your prices and can book a visit straight away.
        </p>
      </header>

      <div className="space-y-6">
        {left.length ? (
          <Notice tone="warn" title={`${left.length === 1 ? "One step" : `${left.length} steps`} left`}>
            <ul className="mt-1 space-y-1">
              {left.map((step) => (
                <li key={step.id}>
                  <Link href={setupStepPath(step.id)} className="font-semibold underline underline-offset-4">
                    {step.title}
                  </Link>
                  : {step.summary.charAt(0).toLowerCase() + step.summary.slice(1)}.
                </li>
              ))}
            </ul>
          </Notice>
        ) : null}

        <Card>
          <CardHeader title="Your quote page" description="Share it anywhere customers find you: texts, emails, invoices, your truck." />
          <CardBody className="space-y-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <a href={url} target="_blank" rel="noopener" className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-(--radius-control) bg-sunken px-3.5 font-mono text-sm text-ink hover:underline">
                <span className="truncate">{display}</span>
                <ExternalLink className="size-4 shrink-0 text-muted" aria-hidden="true" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
              <CopyButton value={url} label="Copy address" size="md" className="shrink-0" />
            </div>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`${QR}?format=svg`} alt={`QR code that opens ${display}`} width={136} height={136} className="size-34 shrink-0 self-center rounded-lg border border-line bg-white p-1 sm:self-auto" />
              <div className="space-y-3">
                <p className="text-sm text-muted">For flyers, yard signs and business cards. Requests that come through it are counted as QR code requests.</p>
                <a href={`${QR}?format=png&download=1`} download className={buttonClass({ variant: "secondary" })}>
                  <Download className="size-4" aria-hidden="true" />
                  Download QR code
                </a>
              </div>
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Try it yourself" description="Ask for a quote the way a customer would and see the estimate they get." />
          <CardBody>
            <LinkButton href={quotePath(business)} target="_blank" rel="noopener" icon={<Send className="size-4" aria-hidden="true" />} className="w-full sm:w-auto">
              Send yourself a test request
            </LinkButton>
            <p className="mt-2 text-sm text-muted">Use your own email address. You can mark the request as not real afterwards so it stays out of your numbers.</p>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Where requests show up" />
          <CardBody>
            <ul className="space-y-3 text-[15px] text-ink-2">
              <li className="flex gap-3">
                <Inbox className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
                <span>
                  In{" "}
                  <Link href="/app/leads" className="font-semibold text-ink underline underline-offset-4">
                    Requests
                  </Link>
                  , each with its estimate and what the customer told you.
                </span>
              </li>
              <li className="flex gap-3">
                <Bell className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
                <span>
                  {alerts ? (
                    <>
                      By email to <strong className="font-semibold text-ink">{user.email}</strong> the moment one arrives.{" "}
                    </>
                  ) : (
                    <>Email alerts for new requests are off. </>
                  )}
                  <Link href="/app/settings/notifications" className="font-semibold text-ink underline underline-offset-4">
                    Change alerts
                  </Link>
                </span>
              </li>
              <li className="flex gap-3">
                <LayoutDashboard className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
                <span>On your overview, with how long each one has been waiting. Customers who hear back quickly are more likely to hire you.</span>
              </li>
            </ul>
          </CardBody>
        </Card>

        <div className="flex flex-col gap-3 border-t border-line pt-5 sm:flex-row sm:justify-end">
          <LinkButton href="/app" size="lg" className="w-full sm:w-auto">
            Go to your overview
          </LinkButton>
        </div>
      </div>
    </SetupFrame>
  );
}
