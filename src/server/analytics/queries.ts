import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { DateTime, IANAZone } from "luxon";
import type { PostStatus, SocialPlatform } from "@/lib/types";
import { getDb, rowsOf } from "../db/client";
import type { Business } from "../db/schema";

/**
 * Read models behind the dashboard's numbers.
 *
 * Clicks and form events are counted when they happened. Everything from the
 * lead onwards follows the leads that arrived in the range: a request from the
 * last day of a month that books a week later still counts as a booking of
 * that month's leads, so each rate compares like with like. Requests marked as
 * spam are left out everywhere.
 */

/** `from` is included, `to` is not. */
export interface DateRange {
  from: Date;
  to: Date;
}

export interface Funnel {
  clicks: number;
  /** Distinct browsers that opened the quote form. */
  formViews: number;
  /** Distinct browsers that began filling it in. */
  formStarts: number;
  leads: number;
  estimatesSent: number;
  estimatesViewed: number;
  /** Leads with a visit or job on the calendar (cancelled bookings do not count). */
  bookings: number;
  jobsWon: number;
  wonRevenueCents: number;
  /**
   * Share of each step that reached the next one, 0 to 1. Null when the earlier
   * step is empty. Capped at 1: people also reach the form without a tracked
   * link, so a later step can be larger than the one before it.
   */
  rates: {
    clickToView: number | null;
    viewToStart: number | null;
    startToLead: number | null;
    leadToEstimate: number | null;
    estimateToView: number | null;
    viewToBooking: number | null;
    bookingToWon: number | null;
  };
}

export interface Outcomes {
  leads: number;
  bookings: number;
  won: number;
  revenueCents: number;
}

export interface SourceStats extends Outcomes {
  /** A platform id, another tracked surface ("email", "qr", "website") or "direct" when the source is unknown. */
  platform: string;
  clicks: number;
  /** Clicks on a post's own link; the rest came through the profile link. */
  postClicks: number;
  /** Leads that came through a post's own link. */
  exact: Outcomes;
  /** Leads from the profile link, matched to the latest post on that platform. */
  modeled: Outcomes;
}

export interface PostStats extends Outcomes {
  postId: string;
  creativeId: string;
  platforms: SocialPlatform[];
  status: PostStatus;
  publishedAt: Date | null;
  /** Clicks on the post's own links. Profile-link clicks cannot be tied to one post and appear per platform only. */
  clicks: number;
  /** Leads that came through the post's own link. */
  exactLeads: number;
  /** Leads from a profile link, matched to this post. */
  modeledLeads: number;
}

export interface ResponseTimes {
  /** Median seconds from the request to its estimate being on screen or emailed, whichever came first. */
  medianSecondsToEstimate: number | null;
  estimateSamples: number;
  /** Median minutes until the contractor first opened or acted on the request. */
  medianMinutesToFirstAction: number | null;
  firstActionSamples: number;
}

export interface TimelineDay {
  /** Calendar day in the business time zone, yyyy-mm-dd. */
  date: string;
  leads: number;
  /** Bookings made that day. */
  bookings: number;
}

const at = (date: Date): SQL => sql`${date.toISOString()}::timestamptz`;

/** The leads that arrived in the range, with what became of each. */
function leadCohort(businessId: string, range: DateRange): SQL {
  return sql`
    select l.id, l.status, l.created_at, l.first_action_at, l.won_value_cents,
      nullif(l.source->>'platform', '') as platform,
      nullif(l.source->>'postId', '') as post_id,
      l.source->>'confidence' as confidence,
      exists (select 1 from bookings b where b.lead_id = l.id and b.business_id = l.business_id and b.status <> 'canceled') as booked
    from leads l
    where l.business_id = ${businessId}
      and l.created_at >= ${at(range.from)} and l.created_at < ${at(range.to)}
      and l.status <> 'spam'`;
}

const OUTCOME_COLUMNS = sql`
  count(*)::int as leads,
  count(*) filter (where booked)::int as bookings,
  count(*) filter (where status = 'won')::int as won,
  coalesce(sum(won_value_cents) filter (where status = 'won'), 0)::float8 as revenue`;

/** Clicks in the range joined to their link. The join also keeps one tenant's events away from another's links. */
function clicksFrom(businessId: string, range: DateRange): SQL {
  return sql`
    from events e
    join links k on k.code = e.link_code and k.business_id = e.business_id
    where e.business_id = ${businessId} and e.type = 'link_click'
      and e.created_at >= ${at(range.from)} and e.created_at < ${at(range.to)}`;
}

function rate(next: number, previous: number): number | null {
  return previous > 0 ? Math.min(1, next / previous) : null;
}

const emptyOutcomes = (): Outcomes => ({ leads: 0, bookings: 0, won: 0, revenueCents: 0 });

function addOutcomes(target: Outcomes, row: { leads: number; bookings: number; won: number; revenue: number }): void {
  target.leads += row.leads;
  target.bookings += row.bookings;
  target.won += row.won;
  target.revenueCents += Math.round(row.revenue);
}

export async function funnel(businessId: string, range: DateRange): Promise<Funnel> {
  const db = await getDb();
  const [row] = rowsOf<{
    clicks: number;
    form_views: number;
    form_starts: number;
    leads: number;
    sent: number;
    viewed: number;
    bookings: number;
    won: number;
    revenue: number;
  }>(
    await db.execute(sql`
      with ev as (
        select
          -- Counted exactly as bySource counts them, so the per-platform clicks add up to this total.
          (select count(*)::int ${clicksFrom(businessId, range)}) as clicks,
          count(distinct visitor_id) filter (where type = 'form_view')::int as form_views,
          count(distinct visitor_id) filter (where type = 'form_start')::int as form_starts
        from events
        where business_id = ${businessId}
          and type in ('form_view', 'form_start')
          and created_at >= ${at(range.from)} and created_at < ${at(range.to)}
      ), cohort as (${leadCohort(businessId, range)}
      ), progress as (
        select c.*,
          exists (select 1 from estimates e where e.lead_id = c.id and e.business_id = ${businessId} and e.sent_at is not null) as sent,
          exists (select 1 from estimates e where e.lead_id = c.id and e.business_id = ${businessId} and e.first_viewed_at is not null) as viewed
        from cohort c
      ), totals as (
        select ${OUTCOME_COLUMNS},
          count(*) filter (where sent)::int as sent,
          count(*) filter (where viewed)::int as viewed
        from progress
      )
      select ev.clicks, ev.form_views, ev.form_starts, totals.* from ev cross join totals
    `),
  );
  const counts = {
    clicks: row.clicks,
    formViews: row.form_views,
    formStarts: row.form_starts,
    leads: row.leads,
    estimatesSent: row.sent,
    estimatesViewed: row.viewed,
    bookings: row.bookings,
    jobsWon: row.won,
  };
  return {
    ...counts,
    wonRevenueCents: Math.round(row.revenue),
    rates: {
      clickToView: rate(counts.formViews, counts.clicks),
      viewToStart: rate(counts.formStarts, counts.formViews),
      startToLead: rate(counts.leads, counts.formStarts),
      leadToEstimate: rate(counts.estimatesSent, counts.leads),
      estimateToView: rate(counts.estimatesViewed, counts.estimatesSent),
      viewToBooking: rate(counts.bookings, counts.estimatesViewed),
      bookingToWon: rate(counts.jobsWon, counts.bookings),
    },
  };
}

/** Clicks and outcomes per platform, busiest first. Leads without a known source are grouped as "direct". */
export async function bySource(businessId: string, range: DateRange): Promise<SourceStats[]> {
  const db = await getDb();
  const rows = rowsOf<{
    platform: string;
    confidence: string | null;
    clicks: number;
    post_clicks: number;
    leads: number;
    bookings: number;
    won: number;
    revenue: number;
  }>(
    await db.execute(sql`
      with cohort as (${leadCohort(businessId, range)})
      select coalesce(k.platform, 'direct') as platform, null as confidence,
        count(*)::int as clicks, count(*) filter (where k.post_id is not null)::int as post_clicks,
        0 as leads, 0 as bookings, 0 as won, 0::float8 as revenue
      ${clicksFrom(businessId, range)}
      group by 1
      union all
      select coalesce(platform, 'direct'), coalesce(confidence, 'none'), 0, 0, ${OUTCOME_COLUMNS}
      from cohort
      group by 1, 2
    `),
  );

  const sources = new Map<string, SourceStats>();
  for (const row of rows) {
    let stats = sources.get(row.platform);
    if (!stats) {
      stats = { platform: row.platform, clicks: 0, postClicks: 0, ...emptyOutcomes(), exact: emptyOutcomes(), modeled: emptyOutcomes() };
      sources.set(row.platform, stats);
    }
    stats.clicks += row.clicks;
    stats.postClicks += row.post_clicks;
    addOutcomes(stats, row);
    if (row.confidence === "exact") addOutcomes(stats.exact, row);
    if (row.confidence === "modeled") addOutcomes(stats.modeled, row);
  }
  return [...sources.values()].sort((a, b) => b.leads - a.leads || b.clicks - a.clicks || a.platform.localeCompare(b.platform));
}

/**
 * Numbers per post, newest first: every post published in the range, plus
 * older posts that still drew clicks or leads in it.
 */
export async function byPost(businessId: string, range: DateRange, opts: { limit?: number } = {}): Promise<PostStats[]> {
  const db = await getDb();
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200);
  const rows = rowsOf<{
    id: string;
    creative_id: string;
    platforms: SocialPlatform[];
    status: PostStatus;
    published_ms: number | null;
    clicks: number;
    leads: number;
    exact_leads: number;
    modeled_leads: number;
    bookings: number;
    won: number;
    revenue: number;
  }>(
    await db.execute(sql`
      with clicks as (
        select k.post_id, count(*)::int as clicks
        ${clicksFrom(businessId, range)} and k.post_id is not null
        group by k.post_id
      ), cohort as (${leadCohort(businessId, range)}
      ), attributed as (
        select post_id, ${OUTCOME_COLUMNS},
          count(*) filter (where confidence = 'exact')::int as exact_leads,
          count(*) filter (where confidence = 'modeled')::int as modeled_leads
        from cohort
        where post_id is not null
        group by post_id
      )
      select p.id, p.creative_id, p.platforms, p.status,
        (extract(epoch from p.published_at) * 1000)::float8 as published_ms,
        coalesce(c.clicks, 0)::int as clicks,
        coalesce(a.leads, 0)::int as leads,
        coalesce(a.exact_leads, 0)::int as exact_leads,
        coalesce(a.modeled_leads, 0)::int as modeled_leads,
        coalesce(a.bookings, 0)::int as bookings,
        coalesce(a.won, 0)::int as won,
        coalesce(a.revenue, 0)::float8 as revenue
      from posts p
      left join clicks c on c.post_id = p.id
      left join attributed a on a.post_id = p.id
      where p.business_id = ${businessId}
        and ((p.published_at >= ${at(range.from)} and p.published_at < ${at(range.to)}) or c.post_id is not null or a.post_id is not null)
      order by p.published_at desc nulls last, p.id
      limit ${limit}
    `),
  );
  return rows.map((row) => ({
    postId: row.id,
    creativeId: row.creative_id,
    platforms: row.platforms,
    status: row.status,
    publishedAt: row.published_ms === null ? null : new Date(Math.round(row.published_ms)),
    clicks: row.clicks,
    leads: row.leads,
    exactLeads: row.exact_leads,
    modeledLeads: row.modeled_leads,
    bookings: row.bookings,
    won: row.won,
    revenueCents: Math.round(row.revenue),
  }));
}

export async function responseTimes(businessId: string, range: DateRange): Promise<ResponseTimes> {
  const db = await getDb();
  const [row] = rowsOf<{ estimate_seconds: number | null; estimate_samples: number; action_minutes: number | null; action_samples: number }>(
    await db.execute(sql`
      with cohort as (${leadCohort(businessId, range)}
      ), timed as (
        select c.created_at, c.first_action_at,
          (select min(least(e.shown_at, e.sent_at)) from estimates e where e.lead_id = c.id and e.business_id = ${businessId}) as estimate_at
        from cohort c
      )
      -- The filters matter: greatest() skips nulls, so a lead without an estimate or action would otherwise count as an instant one.
      select
        (percentile_cont(0.5) within group (order by greatest(extract(epoch from (estimate_at - created_at)), 0)) filter (where estimate_at is not null))::float8 as estimate_seconds,
        count(estimate_at)::int as estimate_samples,
        (percentile_cont(0.5) within group (order by greatest(extract(epoch from (first_action_at - created_at)), 0) / 60.0) filter (where first_action_at is not null))::float8 as action_minutes,
        count(first_action_at)::int as action_samples
      from timed
    `),
  );
  return {
    medianSecondsToEstimate: row.estimate_seconds === null ? null : Math.round(row.estimate_seconds),
    estimateSamples: row.estimate_samples,
    medianMinutesToFirstAction: row.action_minutes === null ? null : Math.round(row.action_minutes * 10) / 10,
    firstActionSamples: row.action_samples,
  };
}

function zoneOf(timezone: string): string {
  return IANAZone.isValidZone(timezone) ? timezone : "UTC";
}

/**
 * New requests, and the requests of the range that were booked, per calendar
 * day in the business time zone. A request counts once, on the day its first
 * booking that was not cancelled was made, so a request with a visit and a
 * job, or one cancelled and booked again, is never counted twice. Bookings
 * follow the same lead cohort as the funnel: the chart adds up to the
 * funnel's bookings except for requests booked after the range ends. Days
 * without any are present as zeros.
 */
export async function timeline(business: Pick<Business, "id" | "timezone">, range: DateRange): Promise<TimelineDay[]> {
  if (range.to <= range.from) return [];
  const zone = zoneOf(business.timezone);
  const db = await getDb();
  // `group by 2`: the same expression written twice would carry two different parameters and Postgres would not see them as equal.
  const rows = rowsOf<{ kind: "lead" | "booking"; day: string; n: number }>(
    await db.execute(sql`
      select 'lead' as kind, to_char(l.created_at at time zone ${zone}, 'YYYY-MM-DD') as day, count(*)::int as n
      from leads l
      where l.business_id = ${business.id}
        and l.created_at >= ${at(range.from)} and l.created_at < ${at(range.to)}
        and l.status <> 'spam'
      group by 2
      union all
      select 'booking', to_char(f.booked_at at time zone ${zone}, 'YYYY-MM-DD'), count(*)::int
      from (
        select (select min(b.created_at) from bookings b where b.lead_id = l.id and b.business_id = l.business_id and b.status <> 'canceled') as booked_at
        from leads l
        where l.business_id = ${business.id}
          and l.created_at >= ${at(range.from)} and l.created_at < ${at(range.to)}
          and l.status <> 'spam'
      ) f
      where f.booked_at >= ${at(range.from)} and f.booked_at < ${at(range.to)}
      group by 2
    `),
  );
  const counts = new Map(rows.map((row) => [`${row.kind}:${row.day}`, row.n]));

  const days: TimelineDay[] = [];
  const last = DateTime.fromMillis(range.to.getTime() - 1, { zone }).startOf("day");
  for (let day = DateTime.fromJSDate(range.from, { zone }).startOf("day"); day <= last; day = day.plus({ days: 1 })) {
    const date = day.toFormat("yyyy-MM-dd");
    days.push({ date, leads: counts.get(`lead:${date}`) ?? 0, bookings: counts.get(`booking:${date}`) ?? 0 });
  }
  return days;
}

/** The last `days` whole calendar days in a time zone, today included: the range the dashboard charts. */
export function lastDaysRange(timezone: string, days: number, now: Date = new Date()): DateRange {
  const today = DateTime.fromJSDate(now, { zone: zoneOf(timezone) }).startOf("day");
  // A missing or nonsensical count (NaN from a bad query string) means one day, not an invalid date.
  const count = Number.isFinite(days) ? Math.max(1, Math.trunc(days)) : 1;
  return { from: today.minus({ days: count - 1 }).toJSDate(), to: today.plus({ days: 1 }).toJSDate() };
}
