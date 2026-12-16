import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), browsing-topics=()" },
];

// Read here rather than through env(): this file runs in the build and config loader, outside server code.
const isDev = process.env.NODE_ENV === "development";
const isProd = process.env.NODE_ENV === "production";
/** The Replit workspace shows the dev server inside an iframe on replit.com (see cookieOptions in auth/current.ts). */
const replitWorkspace = Boolean(process.env.REPLIT_DEV_DOMAIN) && process.env.REPLIT_DEPLOYMENT !== "1";

/**
 * Content-Security-Policy without nonces. Nonces need a proxy (middleware),
 * which this app deliberately does not have, and would make every page
 * dynamic, the static home page included. So scripts keep 'unsafe-inline'
 * (Next's own inline bootstrap scripts need it) and the policy earns its keep
 * elsewhere: no script, frame, plugin or connection from another origin, no
 * <base> hijack, forms post only here, and framing limited as below.
 * Images may come from any https origin because stored email previews and
 * provider avatars are absolute URLs; an image cannot run code.
 */
function contentSecurityPolicy(frameAncestors: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    // Development needs the hot-reload websocket.
    `connect-src 'self'${isDev ? " ws: wss:" : ""}`,
    "frame-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
    ...(isProd ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

// Browsers that understand frame-ancestors ignore X-Frame-Options, so the workspace preview is allowed here explicitly.
const ownFrames = replitWorkspace ? "'self' https://replit.com https://*.replit.com https://*.replit.dev" : "'self'";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Native / Node-only packages must stay out of the server bundle.
  serverExternalPackages: [
    "@napi-rs/canvas",
    "sharp",
    "pg",
    "@electric-sql/pglite",
    "@replit/object-storage",
    "nodemailer",
  ],
  // The Replit workspace preview loads the dev server from these hosts.
  allowedDevOrigins: ["*.replit.dev", "**.replit.dev", "*.repl.co", "*.replit.app", "127.0.0.1"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        // Everything except the embeddable quote form may not be framed by other sites. Media files under /m/
        // carry their own, stricter policy from their route; a header set here would replace it.
        source: "/((?!q/|m/).*)",
        headers: [
          ...securityHeaders,
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: contentSecurityPolicy(ownFrames) },
        ],
      },
      {
        source: "/m/:path*",
        headers: [...securityHeaders, { key: "X-Frame-Options", value: "SAMEORIGIN" }],
      },
      {
        // Contractors embed the quote form on their own sites, whatever the address.
        source: "/q/:path*",
        headers: [...securityHeaders, { key: "Content-Security-Policy", value: contentSecurityPolicy("*") }],
      },
    ];
  },
};

export default nextConfig;
