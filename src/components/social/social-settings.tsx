"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, ExternalLink, Link2, RefreshCw, Unplug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import type { SocialAccountView, SocialSettingsView, SocialSyncReply, SocialTargetView } from "@/lib/dto/ads";
import { PLATFORMS } from "@/lib/labels";
import type { SocialPlatform } from "@/lib/types";

const TARGET_FIELDS: Partial<Record<SocialPlatform, string>> = {
  facebook: "facebookPageId",
  linkedin: "linkedinPageId",
  pinterest: "pinterestBoardId",
  google_business: "googleBusinessLocationId",
};

const labelOf = (platform: SocialPlatform) => PLATFORMS[platform].label;

function listOf(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** What a sync after the connect page changed, in one sentence. */
function describeChange(before: SocialAccountView[], after: SocialSyncReply["accounts"]): { tone: "ok" | "warn" | "info"; text: string } {
  const had = new Set(before.map((a) => a.platform));
  const has = new Set(after.map((a) => a.platform));
  const added = after.filter((a) => !had.has(a.platform)).map((a) => labelOf(a.platform));
  const removed = before.filter((a) => !has.has(a.platform)).map((a) => labelOf(a.platform));
  const fixed = after.filter((a) => a.healthy && before.some((b) => b.platform === a.platform && !b.healthy)).map((a) => labelOf(a.platform));
  const broken = after.filter((a) => !a.healthy).map((a) => labelOf(a.platform));
  const parts: string[] = [];
  if (added.length) parts.push(`${listOf(added)} ${added.length === 1 ? "is" : "are"} now connected.`);
  if (fixed.length) parts.push(`${listOf(fixed)} ${fixed.length === 1 ? "works" : "work"} again.`);
  if (removed.length) parts.push(`${listOf(removed)} ${removed.length === 1 ? "is" : "are"} no longer connected.`);
  if (broken.length) parts.push(`${listOf(broken)} still ${broken.length === 1 ? "needs" : "need"} reconnecting.`);
  if (!parts.length) return { tone: "info", text: after.length ? "No changes: the same accounts are connected." : "No accounts were connected. Try again, and finish the steps on the connect page." };
  return { tone: broken.length ? "warn" : "ok", text: parts.join(" ") };
}

function AccountRow({ account, onReconnect, onDisconnect, busy }: { account: SocialAccountView; onReconnect: () => void; onDisconnect: () => void; busy: boolean }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
      <div className="min-w-0">
        <p className="font-semibold text-ink">{account.label}</p>
        <p className="truncate text-sm text-muted">{account.name}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {account.healthy ? (
          <Badge tone="ok">
            <CheckCircle2 className="size-3.5" aria-hidden="true" />
            Connected
          </Badge>
        ) : (
          <>
            <Badge tone="danger">
              <AlertTriangle className="size-3.5" aria-hidden="true" />
              Needs reconnecting
            </Badge>
            <Button size="sm" onClick={onReconnect} loading={busy} icon={<RefreshCw className="size-4" aria-hidden="true" />} className="h-11 sm:h-9">
              Reconnect
            </Button>
          </>
        )}
        <Button size="sm" variant="ghost" onClick={onDisconnect} icon={<Unplug className="size-4" aria-hidden="true" />} className="h-11 sm:h-9">
          Disconnect
        </Button>
      </div>
    </li>
  );
}

function TargetChoice({ target, onSaved }: { target: SocialTargetView; onSaved: () => void }) {
  const toast = useToast();
  const [value, setValue] = useState(target.selectedId ?? "");
  const [saving, setSaving] = useState(false);
  const field = TARGET_FIELDS[target.platform];
  const id = `target-${target.platform}`;

  async function choose(next: string) {
    if (!field) return;
    const previous = value;
    setValue(next);
    setSaving(true);
    try {
      await api("/api/app/social/targets", { method: "PUT", body: { [field]: next || null } });
      toast.success(`${target.noun} saved.`);
      onSaved();
    } catch (err) {
      setValue(previous);
      toast.error(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  if (target.unavailable) {
    return <Notice tone="warn" title={target.noun}>The list could not be read just now. Reload the page in a minute.</Notice>;
  }
  if (!target.options.length) {
    return (
      <Notice tone={target.required ? "warn" : "info"} title={target.noun}>
        {target.required
          ? `No ${target.noun} was found on the connected ${target.label} account. Create one there, then reconnect ${target.label}.`
          : `Posts go to your own ${target.label} profile.`}
      </Notice>
    );
  }
  if (target.options.length === 1 && target.required) {
    return (
      <div>
        <p className="text-sm font-semibold text-ink">{target.noun}</p>
        <p className="mt-0.5 text-sm text-muted">{target.options[0].name}. It is the only one, so posts go there.</p>
      </div>
    );
  }
  return (
    <Field label={target.noun} htmlFor={id} hint={saving ? "Saving..." : `Where ${target.label} posts go.`}>
      <Select id={id} value={value} onChange={(e) => choose(e.target.value)} disabled={saving}>
        {target.required ? (
          <option value="" disabled>
            Choose a {target.noun}
          </option>
        ) : (
          <option value="">Your own profile</option>
        )}
        {target.options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Connected accounts, where each one posts, and the profile links to paste into each profile. */
export function SocialSettings({ view }: { view: SocialSettingsView }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const toast = useToast();
  const [connecting, setConnecting] = useState<SocialPlatform | "all" | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [change, setChange] = useState<{ tone: "ok" | "warn" | "info"; text: string } | null>(null);
  const [leaving, setLeaving] = useState<SocialAccountView | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const synced = useRef(false);
  const before = useRef(view.accounts);

  // Back from the connect page: read the accounts now and say what changed.
  useEffect(() => {
    if (search.get("connected") !== "1" || synced.current) return;
    synced.current = true;
    const run = async () => {
      setSyncing(true);
      try {
        const reply = await api<SocialSyncReply>("/api/app/social/sync", { method: "POST" });
        setChange(describeChange(before.current, reply.accounts));
      } catch (err) {
        setChange({ tone: "warn", text: errorText(err) });
      } finally {
        setSyncing(false);
        router.replace(pathname, { scroll: false });
        router.refresh();
      }
    };
    void run();
  }, [search, pathname, router]);

  async function connect(platform?: SocialPlatform) {
    setConnecting(platform ?? "all");
    // Opened before the request so the browser treats it as a response to the tap and does not block it.
    const tab = view.live ? window.open("", "_blank") : null;
    try {
      const { url } = await api<{ url: string }>("/api/app/social/connect", { method: "POST", body: platform ? { platform } : {} });
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
        toast.info("Finish connecting in the new tab. This page updates when you come back.");
      } else {
        // The demo "connect page" is this page again; staying on the current host keeps the session cookie.
        const back = new URL(url, window.location.href);
        window.location.assign(back.pathname + back.search);
      }
    } catch (err) {
      tab?.close();
      toast.error(errorText(err));
    } finally {
      setConnecting(null);
    }
  }

  async function disconnect() {
    if (!leaving) return;
    setDisconnecting(true);
    try {
      await api(`/api/app/social/accounts/${leaving.platform}`, { method: "DELETE" });
      toast.success(`${leaving.label} disconnected.`);
      setLeaving(null);
      router.refresh();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setDisconnecting(false);
    }
  }

  // Refocusing the tab after connecting elsewhere: show the new state.
  useEffect(() => {
    if (!view.live) return;
    const onFocus = () => router.refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [view.live, router]);

  const connectButton = (
    <Button onClick={() => connect()} loading={connecting === "all"} icon={<Link2 className="size-4" aria-hidden="true" />}>
      {view.accounts.length ? "Connect more accounts" : "Connect accounts"}
    </Button>
  );

  return (
    <div className="space-y-6">
      {!view.live ? (
        <Notice tone="warn" title="Demo mode">
          Posting to social media is not switched on for this TradeQuotes site yet. The accounts below are examples so you can try connecting and posting; nothing appears on your real accounts.
        </Notice>
      ) : null}
      <div aria-live="polite">
        {syncing ? <Notice tone="info">Checking your accounts...</Notice> : change ? <Notice tone={change.tone}>{change.text}</Notice> : null}
      </div>

      <Card>
        <CardHeader
          title="Connected accounts"
          description={view.syncedLabel ?? "Where your ads can be posted."}
          action={view.accounts.length ? connectButton : undefined}
        />
        {view.accounts.length ? (
          <ul className="divide-y divide-line">
            {view.accounts.map((account) => (
              <AccountRow key={account.platform} account={account} busy={connecting === account.platform} onReconnect={() => connect(account.platform)} onDisconnect={() => setLeaving(account)} />
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Link2 className="size-6" aria-hidden="true" />} title="No accounts connected" action={connectButton}>
            Connect Facebook, Instagram, Google Business Profile, TikTok and more on one page. You sign in to each one there; TradeQuotes never sees your passwords.
          </EmptyState>
        )}
      </Card>

      {view.targets === null ? (
        <Notice tone="warn">Your pages, boards and locations could not be read just now. Reload the page in a minute.</Notice>
      ) : view.targets.length ? (
        <Card>
          <CardHeader title="Where posts go" description="Some platforms post to a page, board or location inside your account." />
          <CardBody className="space-y-5">
            {view.targets.map((target) => (
              <TargetChoice key={target.platform} target={target} onSaved={() => router.refresh()} />
            ))}
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Profile links" description="Instagram, TikTok and YouTube do not let people tap links in captions, so your posts point to the link in your profile. Paste these once; each one is tracked, so you see which platform brings requests." />
        <ul className="divide-y divide-line">
          {view.bioLinks.map((link) => (
            <li key={link.platform} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-ink">{link.label}</p>
                <p className="break-all font-mono text-sm text-ink-2">{link.url}</p>
                <p className="mt-0.5 text-sm text-muted">{link.where}</p>
              </div>
              <CopyButton value={link.url} label="Copy link" className="h-11 sm:h-9" />
            </li>
          ))}
        </ul>
      </Card>

      <p className="text-sm text-muted">
        <ExternalLink className="mr-1 inline size-3.5 align-[-2px]" aria-hidden="true" />
        Connecting opens a secure page from our publishing partner. You can disconnect any account here at any time.
      </p>

      <Dialog
        open={leaving !== null}
        onClose={() => setLeaving(null)}
        size="sm"
        title={leaving ? `Disconnect ${leaving.label}?` : ""}
        description="Scheduled posts cannot go out there while it is disconnected. Posts already made stay on your profile."
        footer={
          <>
            <Button variant="secondary" onClick={() => setLeaving(null)} disabled={disconnecting}>
              Keep it
            </Button>
            <Button variant="danger" onClick={disconnect} loading={disconnecting}>
              Disconnect
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">You can connect it again whenever you like.</p>
      </Dialog>
    </div>
  );
}
