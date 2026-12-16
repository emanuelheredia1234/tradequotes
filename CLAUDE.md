# TradeQuotes

Multi-tenant web app for contractors and trade businesses. A contractor adds their website and photos of finished work; the app builds a brand kit, renders image and video ads from the real photos, publishes them to the contractor's social accounts (Upload-Post API), hosts a public quote-request form, produces an instant estimate from the contractor's price book (Claude + rules), emails it, and lets the customer book a visit. The contractor works leads, estimates and booked jobs in a dashboard.

Hosted on Replit (Reserved VM: one Node process runs the web server and the job worker).

## Stack

- Node 22, TypeScript 5.9 (strict), ESM. Next.js 16.5 App Router, React 19.
- PostgreSQL via Drizzle ORM (`pg`); with no `DATABASE_URL` an embedded PGlite database is used (dev and tests).
- Tailwind CSS v4 (Turbopack loader, tokens in `src/app/globals.css`).
- Rendering: `@napi-rs/canvas` + `sharp` for images, frames piped to `ffmpeg` for video.
- AI: `@anthropic-ai/sdk` (structured outputs with zod 4). Every AI feature has a rule-based fallback and must work with no API key.
- Tests: Vitest (`tests/**`), Playwright (`e2e/**`).

## This is Next.js 16, not the one in your training data

Read the relevant page in `node_modules/next/dist/docs/` before writing framework code. Rules that bite:

- `params`, `searchParams`, `cookies()`, `headers()` are async. Use the generated `PageProps<'/route'>`, `LayoutProps`, `RouteContext` helpers.
- There is no `middleware.ts`/`proxy.ts` in this app. Auth is checked in layouts, pages and route wrappers.
- `cacheComponents` is off. Any page or route that reads the database exports `export const dynamic = "force-dynamic"`.
- Mutations are JSON route handlers under `src/app/api/**`, built with `publicRoute` / `appRoute` / `userRoute` / `adminRoute` from `@/server/http/route` (zod body, auth, same-origin check, rate limit, error mapping). No Server Actions.
- The home page `/` must stay static and database-free (Replit health check).

## Commands

- `npm run dev` (port 5000) · `npm run build` · `npm run start`
- `npm run typecheck` · `npm run lint` · `npm test` (Vitest) · `npx vitest run tests/<dir>`
- `npm run db:generate` after changing `src/server/db/schema.ts` (writes SQL to `drizzle/`; migrations apply automatically on boot)
- `npm run samples -- <photo-dir> [--only tpl] [--formats portrait,story] [--video] [--brand 0|1|2]` renders ad templates to `.tmp/samples` for visual review
- `npm run seed:demo -- --photos <dir> [--ads] [--fresh]` loads a demo business (sign in as `demo@tradequotes.test` / `cedar-stone-demo`); refuses to run against production or with a real email provider
- `npm run test:e2e` runs the Playwright suite against a running dev server with demo data
- Scripts that import server code run with `tsx --conditions=react-server` (see `package.json`).

## Layout

- `src/lib/` isomorphic code: domain types (`types.ts`), ids, colour, formatting. No Node APIs, no secrets.
- `src/server/` server-only code (every file starts with `import "server-only"`):
  `env.ts`, `db/` (schema, client), `auth/`, `http/` (route wrappers, errors), `jobs/` (queue, worker, handlers), `storage/`, `security/`, `creative/` (ad renderer), `ai/`, `email/`, `social/`, plus one folder per domain (`leads/`, `booking/`, `campaigns/`, ...).
- `src/app/` routes: `(marketing)`, `(auth)`, `app/` (dashboard), `q/[slug]` (quote form), `e/[token]` (estimate), `b/[token]` (booking), `u/[token]` (unsubscribe), `l/[code]` (tracked links), `m/[id]/[file]` (media), `api/`.
- `src/server/boot.ts` runs at process start (from `src/instrumentation.ts`): database warm-up, the job worker, the daily maintenance job.
- `src/components/ui/` shared UI primitives (buttons, fields, cards, dialog, toast, tabs, copy button, progress, `usePoll`, `useApiForm`); feature components live next to their route or in `src/components/<feature>/`. Status wording and colours come from `src/lib/labels.ts`.

## Conventions

- Database: `const db = await getDb()`; tables from `schema`. Every query on tenant data filters by `businessId`. Money is integer cents. Timestamps are `timestamptz`; business-local time uses Luxon with the business `timezone`.
- Ids: `newId("led")` etc. from `@/lib/ids`; public capability links use `newToken()`.
- Background work: `enqueue(type, payload, opts)` from `@/server/jobs/queue`; handlers are registered in `jobs/handlers.ts`. Future work (follow-ups, reminders) is a job with `runAt`, never a polling loop: the production database bills while active.
- Inside `db.transaction(async (tx) => ...)` every query goes through `tx`. A query on the outer `db` there waits on a second connection (and deadlocks the embedded database).
- Errors in routes: throw `badRequest()/notFound()/...` from `@/server/http/errors`.
- Validation: zod 4 (`z.email()`, `z.url()`, `z.strictObject`, `error:` messages).
- Config: only through `env()` and the helpers in `@/server/env`. Never read `process.env` elsewhere. Missing keys mean demo mode, not a crash.
- Logging: `logger("scope")`. Never log secrets, tokens, email bodies or customer contact details.
- Dependencies: do not add packages without a strong reason; prefer what is installed.
- Comments explain why, not what. No dead code, no TODOs left behind.

## Content rules (legal, not style)

Generated ads, captions, emails and estimates must be truthful for the specific contractor:

- Never invent prices, discounts, guarantees, awards, statistics, response times, licences or reviews. Reviews shown anywhere are real ones the contractor provided or imported, quoted verbatim.
- Offers appear only when the contractor entered a real offer. "Free estimate" only when the contractor confirmed it.
- Estimates are ranges from the contractor's price book, labelled as an online estimate that is confirmed after a visit. Arithmetic is done in code, never by the model.
- Homeowner emails come from the contractor (reply-to the contractor), carry the business postal address and an unsubscribe link on anything that is not purely transactional. No SMS.
- Customer photos from quote requests are private and never used in ads.
- Claims read from a contractor's website (licensed, insured, free estimates, ratings, offers) are stored as `onboarding.suggestions` and reach the profile only when the contractor confirms them. Ad copy passes through `campaigns/guard.ts`.
- Estimate and follow-up emails are held while the business has no mailing address (`customerEmailBlocker`).

## Ad renderer (`src/server/creative`)

- A template draws a `Scene` (canvas context, size, `safe` rect, `u` = 1% of the short side, brand palette, fonts, photos). Use the helpers in `draw.ts` and `components.ts`; size everything in `u`; keep all text inside `scene.safe`.
- Still templates implement `ImageTemplate`, video templates `VideoTemplate` (see `templates/hero.ts`, `templates/showcase.ts`, `templates/video-common.ts`) and are registered in `templates/index.ts`.
- Every template must look right in all formats it is offered in and with 0, 1 or many photos, long and short copy, all font pairs and light or dark brand colours. Check the rendered files by eye, not just that they render.

## Before you finish a change

Run `npx tsc --noEmit` and the tests for what you touched, and say plainly what you did not verify.
