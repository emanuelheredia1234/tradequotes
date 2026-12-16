import type { MetadataRoute } from "next";

/**
 * Search engines may index the marketing pages and each contractor's public
 * quote page. Estimate, booking and unsubscribe pages are private capability
 * links, and the dashboard and API are not for crawlers.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/q/"],
      disallow: ["/app", "/api/", "/e/", "/b/", "/u/", "/unsubscribe/", "/l/"],
    },
  };
}
