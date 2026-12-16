/** Every background job the app runs, with its payload. */
export interface JobPayloads {
  /** Fetch the contractor's website and build the brand kit, profile and price book suggestions. */
  "business.analyze_website": { businessId: string };
  /** Tag uploaded work photos (service, before/after, quality, focal point). */
  "assets.analyze_photos": { businessId: string; assetIds: string[] };
  /** Plan a set of ads for a campaign, then queue their renders. */
  "campaign.generate": { campaignId: string; images: number; videos: number; serviceId?: string | null };
  /** Render one image or video ad. */
  "creative.render": { creativeId: string };
  /** Send a post to the publishing provider (immediately or scheduled there). */
  "post.publish": { postId: string };
  /** Ask the provider how a submitted post went. */
  "post.sync": { postId: string };
  /** Build the estimate for a new quote request and deliver it. */
  "lead.estimate": { leadId: string };
  /** Send follow-up number `step` for an estimate that has not been booked (0-based; "expiry" for the final reminder). */
  "lead.follow_up": { leadId: string; step: number | "expiry" };
  /** Remind customer and contractor of an upcoming appointment. */
  "booking.reminder": { bookingId: string; hoursBefore: number };
  /** Deliver one stored email. */
  "email.send": { emailId: string };
  /** Refresh which social accounts a business has connected. */
  "social.sync": { businessId: string };
  /** Once a day: delete abandoned customer photo drafts, expired sessions and old job records. */
  "maintenance.daily": Record<string, never>;
}

export type JobType = keyof JobPayloads;

export interface JobContext {
  jobId: string;
  /** 1 for the first try. */
  attempt: number;
  maxAttempts: number;
  /** Report progress for the UI (0-100). */
  progress(pct: number, note?: string): Promise<void>;
}

export interface JobHandler<T extends JobType> {
  run(payload: JobPayloads[T], ctx: JobContext): Promise<Record<string, unknown> | void>;
  /** CPU-heavy jobs (video renders) run one at a time per process. */
  heavy?: boolean;
  maxAttempts?: number;
  /** Delay before retry number `attempt + 1`. */
  retryDelayMs?(attempt: number): number;
  /** Called once when the job has failed for the last time. */
  onGiveUp?(payload: JobPayloads[T], error: string): Promise<void>;
}

export type JobHandlers = { [T in JobType]: JobHandler<T> };
