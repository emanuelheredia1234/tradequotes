"use client";

import Link from "next/link";
import { CalendarClock, CheckCircle2, Send, Settings2 } from "lucide-react";
import { DateTime } from "luxon";
import { useEffect, useRef, useState } from "react";
import { Button, LinkButton, Spinner } from "@/components/ui/button";
import { Notice } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/progress";
import { Segmented } from "@/components/ui/tabs";
import { usePoll } from "@/components/ui/use-poll";
import { ApiError, api, errorText } from "@/lib/client/api";
import {
  MIN_SCHEDULE_LEAD_MINUTES,
  type AdDetail,
  type PlatformPreview,
  type PublishOptions,
} from "@/lib/dto/ads";
import type { SocialPlatform } from "@/lib/types";
import { PlatformResults, PostStatusBadges } from "./post-item";

type When = "now" | "later";

/** Shows the text a platform will get, with the not-yet-created tracked link marked as such. */
function PreviewText({
  text,
  placeholder,
}: {
  text: string;
  placeholder: string;
}) {
  const parts = text.split(placeholder);
  return (
    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink">
      {parts.map((part, i) => (
        <span key={i}>
          {part}
          {i < parts.length - 1 ? (
            <mark className="rounded bg-info-soft px-1 font-semibold text-info">
              tracked link
            </mark>
          ) : null}
        </span>
      ))}
    </p>
  );
}

function PlatformPreviewCard({
  label,
  preview,
  placeholder,
}: {
  label: string;
  preview: PlatformPreview;
  placeholder: string;
}) {
  return (
    <details className="group rounded-(--radius-control) border border-line bg-surface open:shadow-card">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
        <span>{label}</span>
        <span className="text-xs font-semibold text-muted group-open:hidden">
          Show text
        </span>
        <span className="hidden text-xs font-semibold text-muted group-open:inline">
          Hide text
        </span>
      </summary>
      <div className="space-y-3 border-t border-line px-3 py-3">
        {preview.title ? (
          <p className="text-sm">
            <span className="font-semibold text-muted">Title: </span>
            <span className="text-ink">{preview.title}</span>
          </p>
        ) : null}
        <PreviewText text={preview.text} placeholder={placeholder} />
        {preview.firstComment ? (
          <div className="rounded-lg bg-sunken px-3 py-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">
              First comment
            </p>
            <PreviewText
              text={preview.firstComment}
              placeholder={placeholder}
            />
          </div>
        ) : null}
        <p className="text-xs text-muted">{preview.placement}</p>
      </div>
    </details>
  );
}

function toInstant(date: string, time: string, zone: string): DateTime | null {
  if (!date || !time) return null;
  const at = DateTime.fromISO(`${date}T${time}`, { zone });
  return at.isValid ? at : null;
}

/** The provider needs a little time to take a scheduled post. */
function startsTooSoon(at: DateTime): boolean {
  return at.toMillis() < Date.now() + MIN_SCHEDULE_LEAD_MINUTES * 60_000;
}

/** Posts can be scheduled up to a year ahead; the publishing service takes nothing later. */
const MAX_AHEAD_DAYS = 365;

function tooFarAhead(at: DateTime): boolean {
  return at.toMillis() > Date.now() + MAX_AHEAD_DAYS * 86_400_000;
}

interface Props {
  ad: AdDetail;
  open: boolean;
  onClose: () => void;
  /** Called with the ad as it is after the post was created, so its post list is current. */
  onPosted: () => void;
}

/** Choose platforms, see the exact text each gets, post now or schedule, then follow the post. */
export function PublishDialog({ ad, open, onClose, onPosted }: Props) {
  const [options, setOptions] = useState<PublishOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<SocialPlatform[]>([]);
  const [when, setWhen] = useState<When>("now");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [postId, setPostId] = useState<string | null>(null);
  // Set synchronously on the first submit, so a double click or Enter pressed twice sends one post, not two.
  const sending = useRef(false);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error)
      errorRef.current?.scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      });
  }, [error]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api<{ options: PublishOptions }>(
      `/api/app/creatives/${ad.id}/publish-options`,
      { signal: controller.signal },
    )
      .then(({ options }) => {
        setOptions(options);
        setSelected(
          options.platforms.filter((p) => p.publishable).map((p) => p.platform),
        );
        setDate(options.suggested.date);
        setTime(options.suggested.time);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setLoadError(errorText(err));
      });
    return () => controller.abort();
  }, [open, ad.id]);

  // The post is followed through the ad, which lists its posts with per-platform results.
  const { data: followed } = usePoll<{ ad: AdDetail }>(
    postId ? `/api/app/creatives/${ad.id}` : null,
    {
      enabled: Boolean(postId) && when === "now",
      intervalMs: 1500,
      maxIntervalMs: 5000,
      done: (data) => {
        const post = data.ad.posts.find((p) => p.id === postId);
        return Boolean(
          post && post.status !== "scheduled" && post.status !== "publishing",
        );
      },
    },
  );
  const post = followed?.ad.posts.find((p) => p.id === postId) ?? null;

  function close() {
    if (submitting) return;
    if (postId) onPosted();
    setOptions(null);
    setLoadError(null);
    setPostId(null);
    sending.current = false;
    setError(null);
    setWhen("now");
    onClose();
  }

  const at =
    when === "later" && options
      ? toInstant(date, time, options.timezone)
      : null;
  const [timeInvalid, setTimeInvalid] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!options || sending.current || postId) return;
    setError(null);
    setTimeInvalid(false);
    if (!selected.length) return setError("Choose at least one place to post.");
    if (when === "later") {
      if (!at || startsTooSoon(at)) {
        setTimeInvalid(true);
        return setError(
          at
            ? `Choose a time at least ${MIN_SCHEDULE_LEAD_MINUTES} minutes from now.`
            : "Choose a date and a time.",
        );
      }
      if (tooFarAhead(at)) {
        setTimeInvalid(true);
        return setError(
          "Posts can be scheduled up to a year ahead. Choose an earlier date.",
        );
      }
    }
    sending.current = true;
    setSubmitting(true);
    try {
      const reply = await api<{ post: { id: string } }>("/api/app/posts", {
        method: "POST",
        body: {
          creativeId: ad.id,
          platforms: selected,
          scheduledAt: at ? at.toUTC().toISO() : null,
        },
      });
      setPostId(reply.post.id);
    } catch (err) {
      sending.current = false;
      const fields = err instanceof ApiError ? Object.values(err.fields) : [];
      setError(fields.length ? fields.join(" ") : errorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  const publishable = options?.platforms.filter((p) => p.publishable) ?? [];
  const blocked = options?.platforms.filter((p) => !p.publishable) ?? [];
  const toggle = (platform: SocialPlatform, on: boolean) =>
    setSelected((list) =>
      on ? [...list, platform] : list.filter((p) => p !== platform),
    );

  const clock = (t: DateTime) =>
    t.toFormat(t.minute ? "h:mm a" : "h a").toLowerCase();
  const dayFormat =
    at && options && at.year !== DateTime.fromISO(options.today).year
      ? "ccc, LLL d, yyyy"
      : "ccc, LLL d";
  const scheduledLabel =
    at && options
      ? `${at.toFormat(dayFormat)} at ${clock(at)}, ${options.timezoneLabel}`
      : "";
  // On the night clocks go forward an hour of times does not exist; the post then goes out at the shifted time, said up front.
  const shifted =
    at && at.toFormat("HH:mm") !== time
      ? `${DateTime.fromISO(`2000-01-01T${time}`).toFormat("h:mm a").toLowerCase()} does not exist on that day because the clocks go forward. It would go out at ${clock(at)}.`
      : null;

  let body: React.ReactNode;
  let footer: React.ReactNode;
  if (postId) {
    const finished =
      post && post.status !== "scheduled" && post.status !== "publishing";
    body =
      when === "later" ? (
        <div className="space-y-3 py-2 text-center" aria-live="polite">
          <CalendarClock
            className="mx-auto size-10 text-ok"
            aria-hidden="true"
          />
          <p className="text-base font-bold text-ink">
            Scheduled for {scheduledLabel}
          </p>
          <p className="text-sm text-muted">
            It goes out on its own. You can cancel it until shortly before, from
            Scheduled and posted.
          </p>
        </div>
      ) : (
        <div className="space-y-4" aria-live="polite">
          <div className="flex items-center gap-3">
            {finished ? (
              <CheckCircle2
                className="size-6 shrink-0 text-ok"
                aria-hidden="true"
              />
            ) : (
              <Spinner className="size-6 shrink-0 text-muted" />
            )}
            <p className="text-base font-bold text-ink">
              {finished
                ? post?.simulated
                  ? "Simulated post recorded"
                  : post?.status === "published"
                    ? "Posted"
                    : "Finished, with problems"
                : "Posting now"}
            </p>
            {post ? <PostStatusBadges post={post} /> : null}
          </div>
          {post ? (
            <PlatformResults post={post} />
          ) : (
            <Skeleton className="h-24 w-full" />
          )}
          {post?.simulated ? (
            <p className="text-sm text-muted">
              Simulated: nothing appeared on social media.
            </p>
          ) : null}
        </div>
      );
    footer = <Button onClick={close}>Done</Button>;
  } else if (loadError) {
    body = <Notice tone="danger">{loadError}</Notice>;
    footer = (
      <Button variant="secondary" onClick={close}>
        Close
      </Button>
    );
  } else if (!options) {
    body = (
      <div
        className="space-y-3"
        aria-busy="true"
        aria-label="Loading where this ad can go"
      >
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-2/3" />
      </div>
    );
    footer = null;
  } else if (!publishable.length) {
    body = (
      <div className="space-y-4">
        <Notice tone="warn" title="Nowhere to post this ad yet">
          Connect your social accounts first.{" "}
          {ad.kind === "video"
            ? "Videos go to Facebook, Instagram, TikTok, YouTube and more."
            : ""}
        </Notice>
        <BlockedList blocked={blocked} />
      </div>
    );
    footer = (
      <LinkButton
        href="/app/settings/social"
        icon={<Settings2 className="size-4" aria-hidden="true" />}
      >
        Connect accounts
      </LinkButton>
    );
  } else {
    body = (
      <form
        id="publish-form"
        onSubmit={submit}
        className="space-y-5"
        noValidate
      >
        {!options.live ? (
          <Notice tone="warn" title="Simulated post">
            Posting to social media is not switched on for this TradeQuotes
            site yet, so nothing will appear on your accounts. The post is
            recorded so you can see how it works.
          </Notice>
        ) : null}
        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-bold text-ink">
            Where to post
          </legend>
          {publishable.map((p) => (
            <Checkbox
              key={p.platform}
              id={`publish-${p.platform}`}
              label={p.label}
              description={p.account ?? undefined}
              checked={selected.includes(p.platform)}
              onChange={(e) => toggle(p.platform, e.target.checked)}
              className="min-h-11"
            />
          ))}
        </fieldset>
        {selected.length ? (
          <div className="space-y-2">
            <p className="text-sm font-bold text-ink">
              What each platform gets
            </p>
            {publishable
              .filter(
                (p) =>
                  selected.includes(p.platform) && options.previews[p.platform],
              )
              .map((p) => (
                <PlatformPreviewCard
                  key={p.platform}
                  label={p.label}
                  preview={options.previews[p.platform] as PlatformPreview}
                  placeholder={options.linkPlaceholder}
                />
              ))}
            <p className="text-xs text-muted">
              Each platform gets its own tracked link, so you can see which post
              brings requests.
            </p>
          </div>
        ) : null}
        <div className="space-y-3">
          <p className="text-sm font-bold text-ink">When</p>
          <Segmented
            label="When to post"
            value={when}
            onChange={setWhen}
            options={[
              { value: "now", label: "Post now" },
              { value: "later", label: "Schedule" },
            ]}
          />
          {when === "later" ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Date" htmlFor="publish-date">
                  <Input
                    id="publish-date"
                    type="date"
                    value={date}
                    min={options.today}
                    max={
                      DateTime.fromISO(options.today)
                        .plus({ days: MAX_AHEAD_DAYS - 1 })
                        .toISODate() ?? undefined
                    }
                    onChange={(e) => {
                      setDate(e.target.value);
                      setTimeInvalid(false);
                    }}
                    invalid={timeInvalid}
                    aria-describedby={error ? "publish-error" : undefined}
                  />
                </Field>
                <Field label="Time" htmlFor="publish-time">
                  <Input
                    id="publish-time"
                    type="time"
                    value={time}
                    step={300}
                    onChange={(e) => {
                      setTime(e.target.value);
                      setTimeInvalid(false);
                    }}
                    invalid={timeInvalid}
                    aria-describedby={error ? "publish-error" : undefined}
                  />
                </Field>
              </div>
              {shifted ? (
                <p className="text-sm font-semibold text-warn">{shifted}</p>
              ) : null}
              <p className="text-sm text-muted">
                {options.timezoneLabel}. Suggested: {options.suggested.label},
                the next evening without a post.{" "}
                {date !== options.suggested.date ||
                time !== options.suggested.time ? (
                  <button
                    type="button"
                    className="font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
                    onClick={() => {
                      setDate(options.suggested.date);
                      setTime(options.suggested.time);
                    }}
                  >
                    Use it
                  </button>
                ) : null}
              </p>
            </div>
          ) : null}
        </div>
        {blocked.length ? (
          <details className="text-sm">
            <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-muted">
              Not available for this ad ({blocked.length})
            </summary>
            <BlockedList blocked={blocked} />
          </details>
        ) : null}
        {error ? (
          // Scrolled into view: on a phone the form is taller than the dialog and the message would sit below the fold.
          <div id="publish-error" ref={errorRef} role="alert">
            <Notice tone="danger">{error}</Notice>
          </div>
        ) : null}
      </form>
    );
    footer = (
      <>
        <Button variant="secondary" onClick={close} disabled={submitting}>
          Cancel
        </Button>
        <Button
          type="submit"
          form="publish-form"
          loading={submitting}
          disabled={!selected.length}
          icon={
            when === "now" ? (
              <Send className="size-4" aria-hidden="true" />
            ) : (
              <CalendarClock className="size-4" aria-hidden="true" />
            )
          }
        >
          {when === "now" ? `Post now to ${selected.length}` : "Schedule post"}
        </Button>
      </>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      size="lg"
      title={postId ? "Your post" : "Post this ad"}
      description={postId ? undefined : ad.headline}
      footer={footer}
    >
      {body}
    </Dialog>
  );
}

function BlockedList({ blocked }: { blocked: PublishOptions["platforms"] }) {
  return (
    <ul className="mt-1 divide-y divide-line rounded-(--radius-control) border border-line">
      {blocked.map((p) => (
        <li
          key={p.platform}
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2"
        >
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink">{p.label}</p>
            <p className="text-sm text-muted">{p.message}</p>
          </div>
          {p.fixHref ? (
            <Link
              href={p.fixHref}
              className="inline-flex min-h-11 items-center text-sm font-semibold text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
            >
              Fix this
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
