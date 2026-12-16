import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), browsing-topics=()" },
];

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
        // Everything except the embeddable quote form may not be framed by other sites.
        source: "/((?!q/).*)",
        headers: [...securityHeaders, { key: "X-Frame-Options", value: "SAMEORIGIN" }],
      },
      {
        source: "/q/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
