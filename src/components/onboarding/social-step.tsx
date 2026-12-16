"use client";

import { AlertTriangle, CheckCircle2, ExternalLink, Info } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, LinkButton } from "@/components/ui/button";
import { Card, CardBody, CardHeader, Notice } from "@/components/ui/card";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import { PLATFORMS, PLATFORM_ORDER } from "@/lib/labels";
import type { ConnectedAccount, SocialPlatform } from "@/lib/types";
import { StepFooter } from "./setup-frame";

interface Props {
  /** False when no publishing key is configured: connections and posts are simulated. */
  live: boolean;
  accounts: ConnectedAccount[];
  back: string | null;
  next: string;
}

/** Where homeowners look for a local contractor first. */
const FIRST = new Set<SocialPlatform>(["facebook", "instagram", "google_business"]);

const WHY: Partial<Record<SocialPlatform, string>> = {
  facebook: "Where neighbours ask each other for recommendations.",
  instagram: "Before and after photos do well here.",
  google_business: "Shows on Google Search and Maps when people look for your trade.",
  tiktok: "Short videos of the work, seen well beyond your followers.",
  youtube: "Your video ads as YouTube Shorts.",
  pinterest: "People plan remodels here, with links back to you.",
};

interface SocialReply {
  live: boolean;
  accounts: ConnectedAccount[];
}

export function SocialStep({ live, accounts: initialAccounts, back, next }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [accounts, setAccounts] = useState(initialAccounts);
  const [busy, setBusy] = useState<SocialPlatform | "sync" | null>(null);
  // Set while the provider's connect page is open in another tab.
  const [away, setAway] = useState(false);

  /** Reads the connections from the provider; resolves to them, or null when that failed (already reported). */
  async function sync(quiet: boolean): Promise<ConnectedAccount[] | null> {
    setBusy("sync");
    try {
      const reply = await api<SocialReply>("/api/app/social/sync", { method: "POST" });
      setAccounts(reply.accounts);
      setAway(false);
      router.refresh();
      if (!quiet) toast.success(reply.accounts.length ? "Accounts updated" : "No accounts connected yet");
      return reply.accounts;
    } catch (err) {
      toast.error(errorText(err));
      return null;
    } finally {
      setBusy(null);
    }
  }

  // Coming back to this tab after connecting in the other one reads the new connections.
  useEffect(() => {
    if (!away) return;
    const onFocus = () => {
      if (!document.hidden) void sync(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
    // `sync` only reads stable setters; re-subscribing on every render is not needed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [away]);

  async function connect(platform: SocialPlatform) {
    // The tab must be opened inside the click; after an await, browsers treat it as a pop-up and block it.
    const tab = live ? window.open("", "_blank") : null;
    setBusy(platform);
    try {
      const { url } = await api<{ url: string }>("/api/app/social/connect", { body: { platform } });
      if (!live) {
        // Demo mode: there is no outside page; the simulated provider connects straight away.
        const accountsNow = await sync(true);
        if (accountsNow?.some((a) => a.platform === platform)) toast.success(`${PLATFORMS[platform].label} connected (demo)`);
        else toast.info(`${PLATFORMS[platform].label} cannot be tried in demo mode.`);
        return;
      }
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
        setAway(true);
      } else {
        window.location.assign(url);
      }
    } catch (err) {
      tab?.close();
      toast.error(errorText(err));
    } finally {
      setBusy((current) => (current === platform ? null : current));
    }
  }

  const connected = new Map(accounts.map((a) => [a.platform, a]));
  const rows = (filter: (p: SocialPlatform) => boolean) => PLATFORM_ORDER.filter(filter);

  // A render function rather than a nested component: a component defined here would remount on every render.
  function renderRow(platform: SocialPlatform) {
    const account = connected.get(platform);
    const label = PLATFORMS[platform].label;
    return (
      <li key={platform} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5 first:pt-0 last:pb-0">
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-ink">{label}</p>
          {account ? (
            account.healthy ? (
              <p className="flex items-center gap-1.5 text-sm text-ok">
                <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate">Connected as {account.name}</span>
              </p>
            ) : (
              <p className="flex items-center gap-1.5 text-sm text-warn">
                <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                Connection expired. Connect it again.
              </p>
            )
          ) : WHY[platform] ? (
            <p className="text-sm text-muted">{WHY[platform]}</p>
          ) : null}
        </div>
        {!account || !account.healthy ? (
          <Button
            variant={FIRST.has(platform) ? "primary" : "secondary"}
            onClick={() => connect(platform)}
            loading={busy === platform}
            disabled={busy !== null && busy !== platform}
            aria-label={`${account ? "Reconnect" : "Connect"} ${label}`}
            icon={live ? <ExternalLink className="size-4" aria-hidden="true" /> : undefined}
          >
            {account ? "Reconnect" : "Connect"}
          </Button>
        ) : null}
      </li>
    );
  }

  return (
    <div className="space-y-6">
      {!live ? (
        <Notice tone="info" title="Demo mode">
          Publishing is not switched on for this installation yet, so connections and posts are simulated: nothing is posted to your real accounts until the operator adds the publishing key.
        </Notice>
      ) : null}

      {away ? (
        <Notice tone="info">
          <span className="flex flex-wrap items-center justify-between gap-3">
            <span className="flex items-start gap-2">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              Finish connecting in the other tab, then come back here.
            </span>
            <Button size="sm" variant="secondary" onClick={() => sync(false)} loading={busy === "sync"}>
              I have connected
            </Button>
          </span>
        </Notice>
      ) : null}

      <Card>
        <CardHeader title="Most useful for local contractors" />
        <CardBody>
          <ul className="divide-y divide-line">
            {rows((p) => FIRST.has(p)).map(renderRow)}
          </ul>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="More places to post" />
        <CardBody>
          <ul className="divide-y divide-line">
            {rows((p) => !FIRST.has(p)).map(renderRow)}
          </ul>
        </CardBody>
      </Card>

      <p className="text-sm text-muted">You sign in on each platform&apos;s own page; we never see your passwords. Nothing is posted until you choose to post an ad, and you can disconnect at any time in Settings, Social.</p>

      <StepFooter back={back} skip={accounts.length ? null : next}>
        {accounts.length ? (
          <LinkButton href={next} size="lg" className="w-full sm:w-auto">
            Continue
          </LinkButton>
        ) : null}
      </StepFooter>
    </div>
  );
}
