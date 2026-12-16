import "server-only";
import type { ImageTemplateId, VideoTemplateId } from "@/lib/types";
import type { ImageTemplate, VideoTemplate } from "../types";
import { beforeAfterTemplate } from "./before-after";
import { checklistTemplate } from "./checklist";
import { collageTemplate } from "./collage";
import { heroTemplate } from "./hero";
import { instantQuoteTemplate } from "./instant-quote";
import { offerTemplate } from "./offer";
import { reviewTemplate } from "./review";
import { serviceAreaTemplate } from "./service-area";
import { splitTemplate } from "./split";
import { trustTemplate } from "./trust";
import { showcaseTemplate } from "./showcase";
import { beforeAfterRevealTemplate } from "./before-after-reveal";
import { offerPromoTemplate } from "./offer-promo";
import { reviewSpotlightTemplate } from "./review-spotlight";
import { tipsTemplate } from "./tips";

const IMAGE_TEMPLATES: Partial<Record<ImageTemplateId, ImageTemplate>> = {
  hero: heroTemplate,
  split: splitTemplate,
  before_after: beforeAfterTemplate,
  review: reviewTemplate,
  collage: collageTemplate,
  offer: offerTemplate,
  checklist: checklistTemplate,
  instant_quote: instantQuoteTemplate,
  service_area: serviceAreaTemplate,
  trust: trustTemplate,
};

const VIDEO_TEMPLATES: Partial<Record<VideoTemplateId, VideoTemplate>> = {
  showcase: showcaseTemplate,
  before_after_reveal: beforeAfterRevealTemplate,
  offer_promo: offerPromoTemplate,
  review_spotlight: reviewSpotlightTemplate,
  tips: tipsTemplate,
};

export const IMAGE_TEMPLATE_IDS = Object.keys(IMAGE_TEMPLATES) as ImageTemplateId[];
export const VIDEO_TEMPLATE_IDS = Object.keys(VIDEO_TEMPLATES) as VideoTemplateId[];

/** Unknown ids fall back to the hero layout so a render never fails on a bad template name. */
export function imageTemplate(id: string): ImageTemplate {
  return IMAGE_TEMPLATES[id as ImageTemplateId] ?? heroTemplate;
}

export function videoTemplate(id: string): VideoTemplate | null {
  return VIDEO_TEMPLATES[id as VideoTemplateId] ?? null;
}

export function isVideoTemplate(id: string): boolean {
  return id in VIDEO_TEMPLATES;
}
