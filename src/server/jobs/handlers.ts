import "server-only";
import type { JobHandlers } from "./types";

/**
 * Job type → handler. Each handler lazily imports the service it needs so that
 * loading the queue stays cheap and import cycles are impossible.
 */
export const jobHandlers: JobHandlers = {
  "business.analyze_website": {
    maxAttempts: 2,
    async run(payload, ctx) {
      const { analyzeWebsiteJob } = await import("../onboarding/analyze");
      return analyzeWebsiteJob(payload.businessId, ctx);
    },
    async onGiveUp(payload, error) {
      const { markWebsiteAnalysisFailed } = await import("../onboarding/analyze");
      await markWebsiteAnalysisFailed(payload.businessId, error);
    },
  },
  "assets.analyze_photos": {
    maxAttempts: 2,
    async run(payload) {
      const { analyzePhotosJob } = await import("../media/analyze");
      return analyzePhotosJob(payload.businessId, payload.assetIds);
    },
  },
  "campaign.generate": {
    maxAttempts: 2,
    async run(payload, ctx) {
      const { generateCampaignJob } = await import("../campaigns/generate");
      return generateCampaignJob(payload.campaignId, { images: payload.images, videos: payload.videos, serviceId: payload.serviceId ?? null }, ctx);
    },
    async onGiveUp(payload, error) {
      const { markCampaignFailed } = await import("../campaigns/generate");
      await markCampaignFailed(payload.campaignId, error);
    },
  },
  "creative.render": {
    heavy: true,
    maxAttempts: 2,
    async run(payload, ctx) {
      const { renderCreativeJob } = await import("../campaigns/render");
      return renderCreativeJob(payload.creativeId, ctx);
    },
    async onGiveUp(payload, error) {
      const { markCreativeFailed } = await import("../campaigns/render");
      await markCreativeFailed(payload.creativeId, error);
    },
  },
  "post.publish": {
    maxAttempts: 4,
    retryDelayMs: (attempt) => [30_000, 120_000, 600_000][attempt - 1] ?? 900_000,
    async run(payload) {
      const { publishPostJob } = await import("../social/publish");
      return publishPostJob(payload.postId);
    },
    async onGiveUp(payload, error) {
      const { markPostFailed } = await import("../social/publish");
      await markPostFailed(payload.postId, error);
    },
  },
  "post.sync": {
    maxAttempts: 8,
    retryDelayMs: (attempt) => Math.min(15 * 60_000, 15_000 * 2 ** (attempt - 1)),
    async run(payload) {
      const { syncPostJob } = await import("../social/publish");
      return syncPostJob(payload.postId);
    },
  },
  "lead.estimate": {
    maxAttempts: 3,
    retryDelayMs: (attempt) => (attempt === 1 ? 3_000 : 15_000),
    async run(payload, ctx) {
      const { estimateLeadJob } = await import("../leads/estimate-job");
      return estimateLeadJob(payload.leadId, ctx);
    },
    async onGiveUp(payload, error) {
      const { estimateGaveUp } = await import("../leads/estimate-job");
      await estimateGaveUp(payload.leadId, error);
    },
  },
  "lead.follow_up": {
    maxAttempts: 3,
    async run(payload) {
      const { followUpJob } = await import("../leads/follow-up");
      return followUpJob(payload.leadId, payload.step);
    },
  },
  "booking.reminder": {
    maxAttempts: 3,
    async run(payload) {
      const { bookingReminderJob } = await import("../booking/reminders");
      return bookingReminderJob(payload.bookingId, payload.hoursBefore);
    },
  },
  "email.send": {
    maxAttempts: 5,
    retryDelayMs: (attempt) => Math.min(60 * 60_000, 30_000 * 3 ** (attempt - 1)),
    async run(payload) {
      const { deliverEmail } = await import("../email/send");
      return deliverEmail(payload.emailId);
    },
    async onGiveUp(payload, error) {
      const { markEmailFailed } = await import("../email/send");
      await markEmailFailed(payload.emailId, error);
    },
  },
  "social.sync": {
    maxAttempts: 2,
    async run(payload) {
      const { syncSocialAccounts } = await import("../social/accounts");
      return syncSocialAccounts(payload.businessId);
    },
  },
  "maintenance.daily": {
    maxAttempts: 2,
    async run() {
      const { runDailyMaintenance } = await import("../maintenance");
      return runDailyMaintenance();
    },
  },
};
