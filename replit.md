# TradeQuotes

## Project Overview
Multi-tenant web app for contractors and trade businesses: image and video ads made from the contractor's work photos, publishing to social accounts through the Upload-Post API, a public quote-request form, instant estimates from the contractor's price list (emailed), visit booking, and a dashboard for requests and booked jobs. `README.md` explains the product; `CLAUDE.md` holds the coding conventions, which apply here too.

## Technology Stack
- Node.js 22, TypeScript (strict), Next.js 16 App Router at the repository root, React 19, Tailwind CSS 4.
- PostgreSQL through Drizzle ORM. Package manager: npm (keep `package-lock.json`; do not switch to pnpm or yarn).
- Images: `@napi-rs/canvas` and `sharp`. Video: frames piped to the system `ffmpeg`.
- AI: Anthropic SDK through `src/server/ai/client.ts` only. Every AI feature has a rule-based fallback.
- Files: `src/server/storage` (Replit App Storage when a bucket exists, otherwise the database).

## Replit Setup (do not change without asking)
- The GitHub repository is the source of truth. Keep changes small and committed.
- Do not convert this project to a workspace or artifacts layout, and do not add a second server.
- Do not edit `.replit` `[deployment]`, `[[ports]]` or `[deployment.database]`.
- Development: `npm run dev` serves on 0.0.0.0:5000 (workflow "Start application").
- Deployment: Reserved VM. One process serves the site and runs the background job worker. Autoscale would pause the worker between requests.
- System dependency: ffmpeg (Nix). Fonts are bundled through npm packages; never rely on system fonts.

## Database
- Schema lives in `src/server/db/schema.ts`; migrations in `drizzle/` are generated with `npm run db:generate` and applied automatically when the app starts (Replit-managed migrations are off).
- Never run `drizzle-kit push` or hand-written DDL against a database.
- Use `DATABASE_URL` exactly as provided.

## Environment
- Optional secrets: `ANTHROPIC_API_KEY`, `RESEND_API_KEY` (or `SMTP_URL`), `UPLOAD_POST_API_KEY`, `UPLOAD_POST_WEBHOOK_SECRET`. Configuration: `EMAIL_FROM`, `APP_URL` (published app), `ADMIN_EMAILS`. Full list in `.env.example`.
- Read configuration only through `src/server/env.ts`. Never hardcode replit.dev or replit.app hostnames: use `appUrl()`.
- Never write user data to the local filesystem in production; it is reset on every publish.

## Coding Standards
- Follow `CLAUDE.md`: zod validation on every route, tenant filtering by `businessId` on every query, money in integer cents, background work as jobs (never timers or polling loops).
- Generated ads, emails and estimates may state only facts the contractor entered. No invented prices, guarantees, reviews or statistics.

## Testing
- `npm run typecheck`, `npm run lint` and `npm test` must pass before proposing a publish.

## Communication Style
- Explain the plan before changing more than one file; ask before adding dependencies.
