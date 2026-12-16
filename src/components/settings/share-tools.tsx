"use client";

import { Download, ExternalLink } from "lucide-react";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { buttonClass } from "@/components/ui/button";
import { PLATFORMS } from "@/lib/labels";
import type { SocialPlatform } from "@/lib/types";

interface Props {
  quoteUrl: string;
  quoteDisplayUrl: string;
  embedSnippet: string;
  /** Null when the links could not be made right now. */
  bioLinks: { platform: SocialPlatform; url: string; connected: boolean }[] | null;
}

const QR = "/api/app/share/qr";

export function ShareTools({ quoteUrl, quoteDisplayUrl, embedSnippet, bioLinks }: Props) {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Your quote page address" description="Put it anywhere customers find you: email signature, invoices, your truck." />
        <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <a href={quoteUrl} target="_blank" rel="noopener" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-(--radius-control) bg-sunken px-3.5 font-mono text-sm text-ink hover:underline">
            <span className="truncate">{quoteDisplayUrl}</span>
            <ExternalLink className="size-4 shrink-0 text-muted" aria-hidden="true" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
          <CopyButton value={quoteUrl} label="Copy address" size="md" className="shrink-0" />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="QR code" description="For flyers, yard signs, door hangers and business cards. Requests that come through it are counted as QR code requests." />
        <CardBody className="flex flex-col gap-5 sm:flex-row sm:items-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`${QR}?format=svg`} alt={`QR code that opens ${quoteDisplayUrl}`} width={160} height={160} className="size-40 shrink-0 self-center rounded-lg border border-line bg-white p-1 sm:self-auto" />
          <div className="space-y-3">
            <p className="text-sm text-muted">Print it at least 2 cm (about 1 inch) wide and test it with your phone before printing many.</p>
            <div className="flex flex-wrap gap-2">
              <a href={`${QR}?format=png&download=1`} download className={buttonClass({ variant: "secondary" })}>
                <Download className="size-4" aria-hidden="true" />
                Download PNG
              </a>
              <a href={`${QR}?format=svg&download=1`} download className={buttonClass({ variant: "secondary" })}>
                <Download className="size-4" aria-hidden="true" />
                Download SVG
              </a>
            </div>
            <p className="text-xs text-muted">PNG works everywhere. SVG stays sharp at any size, for sign makers and printers.</p>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Add the form to your website" description="Paste this where the form should appear on your own site. It resizes itself to fit." />
        <CardBody className="space-y-3">
          <label htmlFor="embed-snippet" className="sr-only">
            Code for your website
          </label>
          <textarea
            id="embed-snippet"
            readOnly
            value={embedSnippet}
            rows={6}
            spellCheck={false}
            onFocus={(e) => e.currentTarget.select()}
            className="block w-full resize-none rounded-(--radius-control) border border-line bg-sunken p-3 font-mono text-xs leading-relaxed text-ink-2 focus:border-(--brand) focus:outline-none focus:ring-4 focus:ring-(--brand)/15"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">Whoever looks after your website can add it in a few minutes.</p>
            <CopyButton value={embedSnippet} label="Copy code" size="md" />
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Links for your social profiles" description="Put each link in that platform's bio or profile. Requests that come through it are then counted to that platform, so you can see where your work comes from." />
        <CardBody>
          {bioLinks ? (
            <ul className="divide-y divide-line">
              {bioLinks.map((link) => (
                <li key={link.platform} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-ink">
                      {PLATFORMS[link.platform]?.label ?? link.platform}
                      {link.connected ? <span className="ml-2 text-xs font-medium text-ok">Connected</span> : null}
                    </p>
                    <p className="truncate font-mono text-sm text-muted">{link.url.replace(/^https?:\/\//, "")}</p>
                  </div>
                  {/* Every row's button reads "Copy"; the group names which link it copies. */}
                  <div role="group" aria-label={`${PLATFORMS[link.platform]?.label ?? link.platform} link`}>
                    <CopyButton value={link.url} label="Copy" className="h-11 px-4" />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Notice tone="warn">Profile links could not be made just now. Reload the page in a minute to try again; your quote page address above works in the meantime.</Notice>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
