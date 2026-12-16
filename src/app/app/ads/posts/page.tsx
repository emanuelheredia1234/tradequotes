import type { Metadata } from "next";
import { CalendarClock } from "lucide-react";
import { LinkButton } from "@/components/ui/button";
import { Card, EmptyState, Notice, PageHeader } from "@/components/ui/card";
import { AdsTabs } from "@/components/ads/ads-tabs";
import { PostCalendar, PostCard } from "@/components/ads/post-list";
import { requireBusiness } from "@/server/auth/current";
import { adPosts } from "@/server/campaigns/dashboard";

export const metadata: Metadata = { title: "Scheduled and posted · Ads" };
export const dynamic = "force-dynamic";

export default async function AdPostsPage() {
  const { business } = await requireBusiness("/app/ads/posts");
  const page = await adPosts(business);
  // Coming up reads soonest first; what already went out reads newest first.
  const upcoming = page.posts.filter((p) => p.status === "scheduled" || p.status === "publishing").reverse();
  const done = page.posts.filter((p) => p.status !== "scheduled" && p.status !== "publishing");

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Ads" description="Every post, where it went and how each platform took it. Times are in your business time zone." />
      <AdsTabs />
      {page.posts.length === 0 ? (
        <Card>
          <EmptyState icon={<CalendarClock className="size-6" aria-hidden="true" />} title="Nothing posted or scheduled yet" action={<LinkButton href="/app/ads">Choose an ad to post</LinkButton>}>
            Open one of your ads and post it now or at a time you choose. Every post shows up here with its platforms.
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-8">
          {!page.live && page.posts.some((p) => p.simulated) ? <Notice tone="warn">Posts marked Simulated were made in demo mode: nothing appeared on social media.</Notice> : null}
          <PostCalendar page={page} />
          <section aria-labelledby="upcoming-heading" className="space-y-3">
            <h2 id="upcoming-heading" className="text-lg font-bold tracking-tight text-ink">
              Coming up
            </h2>
            {upcoming.length ? (
              <ul className="grid gap-4 md:grid-cols-2">
                {upcoming.map((post) => (
                  <PostCard key={post.id} post={post} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Nothing scheduled. A steady few posts a week keeps your business in front of homeowners.</p>
            )}
          </section>
          {done.length ? (
            <section aria-labelledby="done-heading" className="space-y-3">
              <h2 id="done-heading" className="text-lg font-bold tracking-tight text-ink">
                Posted and canceled
              </h2>
              <ul className="grid gap-4 md:grid-cols-2">
                {done.map((post) => (
                  <PostCard key={post.id} post={post} />
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
