# TradeQuotes

Marketing and lead handling for contractors and trade businesses. A contractor adds their website and photos of finished work; TradeQuotes builds their brand kit, makes image and video ads from the real photos, publishes them to their social accounts, and gives them a quote page. Every request gets an instant price range from the contractor's own price list, by email within a minute, and the customer can book a visit straight away. The contractor works requests, estimates and booked jobs from a phone-friendly dashboard.

## What it does

**For the contractor**

- **Setup in minutes.** Enter the website: TradeQuotes reads it for the business name, phone, address, logo, colours, service areas and reviews. Add photos of finished jobs: each one is tagged (before, after, in progress) and cropped around the work. A starting price list comes from one of 24 trade packs (roofing, plumbing, HVAC, electrical, painting, landscaping, remodeling, cleaning and more), every price editable.
- **Ads from their own photos.** Ten still templates (hero, before/after, review, offer, checklist, collage, service area, trust, instant quote, split) in six formats (feed, square, story, landscape, Pinterest, wide) and five short video templates with a soundtrack, all in the contractor's colours and fonts. Ad copy states only facts the contractor entered: no invented prices, discounts, guarantees, awards or reviews.
- **Publishing.** Posts or schedules ads to Facebook, Instagram, Google Business Profile, TikTok, YouTube Shorts, Pinterest, LinkedIn, Threads, X and Bluesky through [Upload-Post](https://upload-post.com). Each platform gets text written for it, with a tracked link placed where that platform allows one (link in bio, first comment, call-to-action button), so every request can be traced to the post that brought it.
- **Requests, estimates and jobs.** A dashboard of new requests with the customer's answers and photos, the estimate that was sent (or is waiting for review), one-tap call and email, outcome tracking (won with value, lost with reason), private notes and a full history of emails. Booked visits appear in an agenda and in the contractor's own calendar through a private subscription link.
- **Numbers that matter.** Clicks, quote page visits, requests, estimates opened, visits booked and jobs won, by platform and by post, and how fast requests get answered.

**For the homeowner**

- A three-step quote form that works on a phone and inside the Instagram, Facebook and TikTok in-app browsers, with optional photos. It can also be embedded on the contractor's own website or opened from a QR code.
- An instant price range on screen, calculated in code from the contractor's price list and clearly labelled as an online estimate to be confirmed on a visit, with good / better / best options where they apply.
- The same estimate by email, sent from the contractor (replies go to them), followed by a short, polite follow-up sequence that stops by itself when the customer books, says "not now" or unsubscribes.
- Booking of a two-hour arrival window, with calendar invites, reminders, and links to reschedule or cancel. No account or password needed.

## Running it on Replit

TradeQuotes is a single Next.js app with a built-in job worker. It runs on a Replit **Reserved VM** (always on), because estimates, follow-ups, reminders, scheduled posts and video rendering happen in the background between requests.

1. **Import.** Open `https://replit.com/github.com/emanuelheredia1234/tradequotes` (for a private repository: replit.com/import → GitHub). Replit installs the dependencies; `.replit` already configures Node 22, PostgreSQL tools, ffmpeg and the run command.
2. **Database.** Tools → Database → create the development database if there is none. The app creates its tables itself on start.
3. **File storage.** Tools → App Storage → create a bucket. Without one, photos and ads are kept in the database, which works but is slower for videos.
4. **Secrets.** Tools → Secrets. Everything is optional; see [Configuration](#configuration). Without keys the app runs in demo mode. Add `TRUSTED_PROXY_HOPS=1` before publishing.
5. **Run.** Press Run and open the preview. The first account you create is the platform admin.
6. **Publish.** Publish → Reserved VM (1 vCPU / 4 GB recommended for video rendering) → check that your secrets are listed under *Production app secrets* → Publish. The first publish creates an empty production database; the app sets it up on start.
7. **Custom domain** (optional). Tools → Domains. Then set `APP_URL` to `https://yourdomain.com` and republish.

To ship changes later: push to GitHub, pull in Replit (Tools → Git), check the preview, then Republish.

## Configuration

Set these in Replit Secrets or in `.env.local` for local development. `.env.example` lists every option with a short explanation.

| Setting | What it turns on |
| --- | --- |
| `DATABASE_URL` | PostgreSQL. Set by Replit. Without it, development uses an embedded database in `.data/`. |
| `APP_URL` | The public address used in emails, links and ads. Derived from the Replit domain when unset. |
| `ANTHROPIC_API_KEY` | Claude for reading websites, tagging photos, planning ads and wording estimates. Arithmetic is always done in code. Without a key every feature uses its rule-based version. `AI_MODEL` overrides the default `claude-opus-5-5`. Requests that the model declines are automatically retried on a fallback model. |
| `RESEND_API_KEY` or `SMTP_URL`, `EMAIL_FROM` | Email delivery. `EMAIL_FROM` must be on a domain you verified with the provider. Without these, emails are stored and visible in the app but not delivered. |
| `UPLOAD_POST_API_KEY`, `UPLOAD_POST_WEBHOOK_SECRET` | Real social publishing. Without the key, posts are simulated and labelled as such. |
| `ADMIN_EMAILS`, `ALLOW_SIGNUP` | Who sees the system status page (a listed address becomes admin after using a password-reset link sent to it); whether new contractors can sign up. |
| `LEGAL_NAME`, `SUPPORT_EMAIL` | Shown in the privacy policy and terms. |
| `TRUSTED_PROXY_HOPS` | **Set this in production** (usually `1` on Replit): the number of proxies in front of the app, so visitors cannot forge the address used for rate limits. The admin status page warns while it is unset. |

### Social publishing with Upload-Post

One Upload-Post account serves every contractor: each business gets its own Upload-Post profile and connects its social accounts through Upload-Post's hosted connect page, which carries the contractor's own name and logo.

- That connect page needs Upload-Post's **Professional plan or higher** ("white-label integration"). Professional includes 25 profiles, one per contractor; larger plans and add-ons hold more. The free plan (2 profiles, 10 uploads a month, no TikTok) is enough to try things out.
- Set `UPLOAD_POST_API_KEY`, choose a long random `UPLOAD_POST_WEBHOOK_SECRET`, and register `https://<your domain>/api/webhooks/upload-post` as the webhook in Upload-Post with that secret (events: upload completed and social account changes). Publishing still works without the webhook; results then arrive by polling, a little later.
- Some limits come from the platforms: X removes links from posts unless you pay for X's link add-on, Google Business Profile does not take these videos, and TikTok may hold a post in the creator's inbox for approval.

### Email

Use a sending address on your own domain and verify the domain with your provider (Resend: Domains → Add domain, then the DNS records it shows). Estimate and follow-up emails carry the contractor's mailing address and an unsubscribe link, as US law requires; until a contractor has entered their address, their estimates wait for their review instead of being emailed.

## Development

Requires Node 22. PostgreSQL is optional (an embedded database is used without `DATABASE_URL`); ffmpeg is needed for video ads.

```bash
npm install
```

```bash
npm run dev
```

The app runs on http://localhost:5000. Useful commands:

| Command | Does |
| --- | --- |
| `npm run seed:demo -- --photos <dir> [--ads]` | Creates a demo business with photos, requests in every stage and booked visits (sign in as `demo@tradequotes.test` / `cedar-stone-demo`). |
| `npm test` | Unit and integration tests (Vitest, embedded database). |
| `npm run test:e2e` | Browser tests (Playwright) against a running dev server. |
| `npm run typecheck`, `npm run lint` | Static checks. |
| `npm run db:generate` | Writes a migration after a change to `src/server/db/schema.ts`. |
| `npm run samples -- <photo dir>` | Renders every ad template to `.tmp/samples` for visual review. |
| `npm run worker` | Runs background jobs in a separate process (when the web process runs with `WORKER_MODE=off`). |

`CLAUDE.md` describes the code layout and conventions in detail.

## How it fits together

- `src/app` holds the pages and JSON API routes: the marketing site, sign-in, the dashboard (`/app`), the public quote page (`/q/<business>`), estimate (`/e/<token>`), appointment (`/b/<token>`) and unsubscribe pages, plus webhooks.
- `src/server` holds the server code by area: database schema and client, authentication, the job queue and worker, file storage, the ad renderer (canvas + ffmpeg), AI calls with their fallbacks, estimates, booking, email, social publishing, link tracking and analytics.
- Background work (estimates, renders, emails, follow-ups, reminders, publishing) runs as database-backed jobs. The worker sleeps until the next job is due instead of polling, so a hosted database that bills while active can go idle.

## Content rules

Generated ads, captions, emails and estimates must be true for the specific contractor. The app only uses facts the contractor entered or confirmed, quotes reviews word for word, shows estimates as ranges from the contractor's own prices, and never uses customers' photos in ads. The privacy policy and terms included in `src/app/(legal)` are starting points written against how the app works; have them reviewed by a lawyer before you take on customers.
