"use client";

import { ExternalLink, RotateCcw, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { api, errorText } from "@/lib/client/api";
import type { AdPostSummary } from "@/lib/dto/ads";
import { POST_STATUS, POST_TARGET_STATUS } from "@/lib/labels";
import type { SocialPlatform } from "@/lib/types";

interface CancelReply {
  canceled: boolean;
  tooLateFor?: SocialPlatform[];
}

/** Per-platform outcome of a post: status, the live post when there is one, and what went wrong. */
export function PlatformResults({ post }: { post: AdPostSummary }) {
  return (
    <ul className="divide-y divide-line rounded-(--radius-control) border border-line">
      {post.results.map((r) => (
        <li key={r.platform} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2">
          <span className="text-sm font-semibold text-ink">{r.label}</span>
          <span className="flex items-center gap-2">
            {/* A green "Published" beside a simulated post would read as live on that platform. */}
            {post.simulated && r.status === "published" ? <Badge tone="warn">Simulated only</Badge> : <Badge tone={POST_TARGET_STATUS[r.status].tone}>{POST_TARGET_STATUS[r.status].label}</Badge>}
            {r.url ? (
              <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink sm:min-h-0">
                View post
                <ExternalLink className="size-3.5" aria-hidden="true" />
                <span className="sr-only">on {r.label} (opens in a new tab)</span>
              </a>
            ) : null}
          </span>
          {r.error ? <p className="w-full text-sm text-danger">{r.error}</p> : null}
        </li>
      ))}
    </ul>
  );
}

/** Cancel and retry for one post, with the confirmation a cancel deserves. */
export function PostActions({ post, onChanged }: { post: AdPostSummary; onChanged: () => void }) {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"cancel" | "retry" | null>(null);

  async function cancel() {
    setBusy("cancel");
    try {
      const reply = await api<CancelReply>(`/api/app/posts/${post.id}/cancel`, { method: "POST" });
      setConfirming(false);
      if (reply.canceled) toast.success("Post canceled. Nothing will go out.");
      else toast.info("Too late to stop some platforms: they are already publishing it.");
      onChanged();
    } catch (err) {
      // Usually the post went out (or started) meanwhile: show its real state rather than a cancel that can no longer work.
      setConfirming(false);
      toast.error(errorText(err));
      onChanged();
    } finally {
      setBusy(null);
    }
  }

  async function retry() {
    setBusy("retry");
    try {
      await api(`/api/app/posts/${post.id}/retry`, { method: "POST" });
      toast.success("Trying the failed platforms again.");
      onChanged();
    } catch (err) {
      toast.error(errorText(err));
      onChanged();
    } finally {
      setBusy(null);
    }
  }

  if (!post.canCancel && !post.canRetry) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {post.canRetry ? (
        <Button size="sm" variant="secondary" onClick={retry} loading={busy === "retry"} icon={<RotateCcw className="size-4" aria-hidden="true" />} className="h-11 sm:h-9">
          Try again
        </Button>
      ) : null}
      {post.canCancel ? (
        <Button size="sm" variant="secondary" onClick={() => setConfirming(true)} icon={<X className="size-4" aria-hidden="true" />} className="h-11 sm:h-9">
          Cancel post
        </Button>
      ) : null}
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        size="sm"
        title="Cancel this post?"
        description={`It was going out ${post.whenLabel}. The ad itself stays, so you can post it again later.`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={busy === "cancel"}>
              Keep it
            </Button>
            <Button variant="danger" onClick={cancel} loading={busy === "cancel"}>
              Cancel post
            </Button>
          </>
        }
      >
        <p className="text-sm text-muted">Platforms that are already publishing it cannot be stopped.</p>
      </Dialog>
    </div>
  );
}

/** One-word status for tight spots; a simulated post never says "Published". */
export function postStatusLabel(post: Pick<AdPostSummary, "status" | "simulated">): string {
  return post.simulated && (post.status === "published" || post.status === "partial") ? "Simulated" : POST_STATUS[post.status].label;
}

export function PostStatusBadges({ post }: { post: AdPostSummary }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {/* A simulated post never appeared anywhere, so it is not shown as published next to the "Simulated" mark. */}
      {post.simulated && (post.status === "published" || post.status === "partial") ? null : <Badge tone={POST_STATUS[post.status].tone}>{POST_STATUS[post.status].label}</Badge>}
      {post.simulated ? <Badge tone="warn">Simulated</Badge> : null}
    </span>
  );
}
