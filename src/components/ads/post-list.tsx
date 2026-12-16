"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Film, ImageIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import type { AdPostRow, AdPostsPage } from "@/lib/dto/ads";
import { POST_STATUS } from "@/lib/labels";
import { PlatformResults, PostActions, PostStatusBadges } from "./post-item";

function Thumb({ ad, className }: { ad: AdPostRow["ad"]; className?: string }) {
  return (
    <span className={cn("relative block shrink-0 overflow-hidden rounded-lg bg-sunken", className)}>
      {ad.thumbUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- the thumbnail is stored at display size.
        <img src={ad.thumbUrl} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
      ) : (
        <span className="flex size-full items-center justify-center text-muted">{ad.kind === "video" ? <Film className="size-4" aria-hidden="true" /> : <ImageIcon className="size-4" aria-hidden="true" />}</span>
      )}
    </span>
  );
}

/** One post with its platforms, the live posts, and cancel or retry. */
export function PostCard({ post }: { post: AdPostRow }) {
  const router = useRouter();
  return (
    <li id={`post-${post.id}`} className="scroll-mt-24 rounded-(--radius-card) border border-line bg-surface p-4 shadow-card">
      <div className="flex gap-3">
        <Link href={`/app/ads/${post.ad.id}`} className="shrink-0" aria-label={`Open the ad: ${post.ad.title}`}>
          <Thumb ad={post.ad} className="h-20 w-16" />
        </Link>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-bold text-ink">{post.whenLabel}</p>
          <Link href={`/app/ads/${post.ad.id}`} className="line-clamp-2 text-sm text-ink-2 hover:underline">
            {post.ad.title}
          </Link>
          <PostStatusBadges post={post} />
        </div>
      </div>
      <div className="mt-3 space-y-3">
        <PlatformResults post={post} />
        {post.error ? <p className="text-sm text-danger">{post.error}</p> : null}
        <PostActions post={post} onChanged={() => router.refresh()} />
      </div>
    </li>
  );
}

/** Four weeks at a glance, Monday first. Shown on wide screens, where seven columns fit. */
export function PostCalendar({ page }: { page: AdPostsPage }) {
  const byId = new Map(page.posts.map((p) => [p.id, p]));
  return (
    <div className="hidden space-y-4 lg:block">
      {page.weeks.map((week) => (
        <section key={week.label} aria-label={week.label}>
          <h3 className="mb-2 text-sm font-bold text-ink">{week.label}</h3>
          <ol className="grid grid-cols-7 gap-2">
            {week.days.map((day) => (
              <li
                key={day.date}
                className={cn("min-h-28 rounded-(--radius-control) border p-2", day.today ? "border-(--brand) bg-surface" : "border-line bg-surface", day.past && "bg-paper opacity-70")}
              >
                <p className={cn("text-xs font-semibold", day.today ? "text-brand-strong" : "text-muted")}>
                  {day.label}
                  {day.today ? <span className="sr-only"> (today)</span> : null}
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {day.postIds.map((id) => {
                    const post = byId.get(id);
                    if (!post) return null;
                    return (
                      <li key={id}>
                        <a href={`#post-${id}`} className="flex items-center gap-1.5 rounded-md p-1 hover:bg-sunken" title={`${post.ad.title}, ${POST_STATUS[post.status].label}`}>
                          <Thumb ad={post.ad} className="h-8 w-6.5" />
                          <span className="min-w-0 text-xs leading-tight">
                            <span className="block font-semibold text-ink">{post.timeLabel}</span>
                            <span className="block truncate text-muted">{POST_STATUS[post.status].label}</span>
                          </span>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
