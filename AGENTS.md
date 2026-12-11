# AGENTS.md

Guidance for Codex in this repository. This file is the short core. The detail lives in `docs/agents/`, and the table at the end says which file to read before touching what. `CLAUDE.md` carries the same guide for Claude Code: keep the two in step.

## 1. What this project is

**Harbour Hair Salon** is the website and booking system of a hair salon in Leeds, UK. It is live at https://www.harbourhair.co.uk in English (no URL prefix) and Traditional Chinese (`/zh-hk`), admin included.

- **Customers** browse services and prices, stylists, the blog, offers and reviews. They sign in (email + password, or Google) to request bookings, which staff then confirm. A Square card deposit is held at booking and taken when staff confirm. Customers can cancel, ask for a new time, and add bookings to their calendar.
- **Staff** run the salon from the admin panel: the schedule (arrivals, drag-to-move, consultation credit), services and pricing, stylists, shifts, timesheets and payroll, content (blog, FAQs, offers), reviews, users (with GDPR erasure), settings, integrations and operations. There is also a staff clock-in kiosk.
- **Other channels stay in sync.** Fresha and the website swap busy time through iCal feeds both ways. The salon's Google Calendar ("HarbourHair") syncs both ways and shows as the staff diary in Admin → Schedule.
- **Brand:** monochrome black, white and grey (client requirement).

## 2. Current state (2026-12-11)

- The public site is live, and **online booking is open to the public** since 2026-11-10 at 21:34 UTC (Admin → Settings; diagnostics passed a minute before). The owner had first opened it on 2026-11-09 at 13:23 and closed it at 13:48. By 2026-11-28: three bookings made online by customers and one entered by staff, £35 of deposits taken on staff approval, no refunds, and no failed card step since #99 (`docs/agents/production-state.md`). The beta tester list (the owner's account) is still set but changes nothing while booking is open. To close booking: Admin → Settings; to reopen it, first a passing diagnostics report under 24 hours old (`LAUNCH.md` §3.9).
- Square **production** keys and the webhook are set. A real £0.01 test booking passed end to end (its refund COMPLETED on 2026-10-19). The account's card rate is "API 1.40% + £0.25", and the location `LMDPK9XXXTJEM` is named "FaithArkLtd". The assistant never captures or refunds real money: staff press those buttons.
- **Operations diagnostics** last passed on 2026-11-10 at 21:34 UTC, with `NOTIFICATIONS_ENABLED=true`. Only switching booking **on** needs a report under 24 hours old. Once on, booking stays on until a run **fails** or the settings the report fingerprinted change; either closes it until a run passes (`operations-readiness.ts`, `LAUNCH.md` §3.7).
- Production flags: `NOTIFICATIONS_ENABLED=true` (since 2026-11-08), `CALENDAR_SYNC_ENABLED=true`, Google Calendar sync on, housekeeping on, late-arrival rule off, Fresha watch and its Google mirror on since 2026-10-27 (`FRESHA_WATCH_ENABLED=true`, `GOOGLE_FRESHA_MIRROR_CALENDAR_ID` = the separate "Fresha（自動同步）" calendar; `docs/google-calendar-setup.md` §9).
- **The £0.01 test deposit** on "Short Over Ears - Wash, Haircut & Blow Dry" was removed on 2026-11-09: that service follows the salon's 50% policy like every other (`LAUNCH.md` §3.8).
- **Calendars (checked 2026-11-03):** Funky, Ivan and Lox swap busy time with Fresha both ways. Lox was linked on 2026-11-03 with the owner's OK, and Lox / FRESHA now takes bookings with its outbound subscription confirmed. Treatwell reads all three website busy feeds every 5 minutes and shows the same blocks. A Treatwell booking reaches the website only when staff copy it into HarbourHair (red `TW`): the accepted blind spot. Fresha's bookings reach Treatwell only through Treatwell's own URL (`&for=treatwell`, shipped 2026-11-03), which adds Fresha's busy time. Each Treatwell link must hold that URL (`LAUNCH.md` §3.3c). Never rotate a stylist's busy-feed URL while any provider takes their bookings. Untick "takes bookings" first, or online booking closes (`LAUNCH.md` §3.3).
- **Owner decisions (2026-10-25, `LAUNCH.md` §3/§4):** Resend stays on Free for now; Treatwell stays (risk accepted); the second admin comes later; the beta tester list stays for now; the privacy notice's entity name stays (FaithArkLtd and Harbour Hair Salon are the same company).
- **December client requests, live since 2026-12-10** (#105; plan `docs/superpowers/plans/2026-12-10-client-requests-plan.md`): staff deposit refunds from any status, customer tiers (VIP1 −10%, VIP2 −20%, CLOSE: no deposit), Admin → Today (takings and in-salon payments), bill lines staff add, customer treatment records with consent-gated media, guest booking that resumes after sign-in (6-digit email code), the 24-hour reply deadline, a WhatsApp button in place of the Fresha/Treatwell buttons on the homepage, and the hair length guide. Then #107 (2026-12-10: email-code limits, safe media deletion, `scripts/usage-check.mjs`) and #108 (2026-12-11: tiers are set on Admin → Customers, filtered VIP 1 / VIP 2 / Close; Admin → Users keeps the administrators and erasure). The preview database is migrated through `20261210120000_client_requests_2026_12` (2026-12-10).
- **Still owed by the owner (2026-12-11):** the R2 bucket and its four `R2_*` variables on Vercel Production. None are set, so the customer record works but refuses photo/video uploads (`LAUNCH.md` §7). **Not yet seen working in production:** the guest sign-in at the confirm step, a photo upload, and a real staff refund (each covered by unit and integration tests only). Open security items for the owner: `LAUNCH.md` §8.
- **Usage, 2026-12-11** (`scripts/usage-check.mjs`): Neon 21.0 CU-h used 1–11 December (2.09 a day), projected 65 of 100 for the month; Resend's busiest day in 30 days was 5 of 100, 12 emails this month. Both OK, no upgrade. Every production deploy takes a `predeploy-*` Neon snapshot (confirmed on the #108 deploy).
- Full dated detail: `docs/agents/production-state.md`. The launch steps, in order: `LAUNCH.md` §3, then the owner decisions in §4.

## 3. Production stack

| Layer | Service | Setup | Plan / cost |
|---|---|---|---|
| App | **Next.js 16** (App Router), React 19, TypeScript 6, Tailwind v4, ESLint 10, pnpm 10, Node 24 (`@types/node` stays on 24.x with it). TypeScript 7 waits for typescript-eslint support (lint and the test loader need the TypeScript 6 compiler API), Prisma 7 for its driver-adapter migration, `@mediapipe/tasks-vision` 1.x for an owner decision: it sends usage metrics to Google (2026-12-11) | `vercel.json` pins region `lhr1` (London) | — |
| Hosting | **Vercel** | Deployed **only** by GitHub Actions after CI (`.github/workflows/deploy.yml`); Vercel's git builds are off. The project firewall is in `infra/vercel-firewall/`; preview URLs sit behind Vercel login | Pro, US$20/month, which includes US$20 of usage credit. The whole team (the developer's other projects too) used US$2.89 in the cycle to 2026-11-24, Harbour US$1.26 |
| Database | **Neon PostgreSQL 18**, `eu-west-2` | Prisma 6. Production `damp-wildflower-12426644`; preview has its own copy, `aged-glitter-18950253` (real customer data: treat it like production) | Free (100 CU-h/month; going over **suspends** the database). **Stays on Free (owner decision 2026-11-08).** With booking open, 1–28 Nov used 54.5 CU-h: about 2.1 a day since opening (1.7 before), so a 31-day month lands near 65. Storage 38 MB of 1 GB, egress 0.19 of 5 GB (checked 2026-11-28). Re-measured 2026-12-11: 21.0 CU-h by the 11th, projected 65. If a month heads past ~85, move to Launch (about US$7/month; the switch moves every database in the Vercel-managed integration) |
| Rate limits | **Upstash Redis**, `eu-west-2` | `lib/rate-limit.ts`; never fails open | Free |
| Email | **Resend** (REST) + React Email | Booking emails go through an outbox; previews only email an allowlist | Free (100/day); the owner keeps Free for now (2026-10-25). Pro is US$20/month |
| Payments | **Square** (Web Payments SDK + REST + webhook) | The salon's own account; production keys on Vercel Production only, sandbox on Preview only. Runbook: `docs/square-payments-setup.md` | 1.4% + 25p per UK card (the account's rate, checked 2026-10-25); no monthly fee |
| Google | Google Cloud project `harbourhair` (`harbourhair-511821`) | The OAuth client for Google sign-in, plus a service account for Calendar sync. Runbook: `docs/google-calendar-setup.md` | Free |
| DNS | IONOS | `www.harbourhair.co.uk` is canonical; DMARC is live | Domain renewal yearly |
| Crons | Vercel crons (UTC) | reminders `0 8`, notifications `*/30 8-19`, calendar-sync `*/30` (staff hours only), fresha-watch `*/5 8-19` (15 minutes before opening until closing; on since 2026-10-27, `FRESHA_WATCH_ENABLED`), housekeeping `15 3` | Read `docs/agents/neon-budget.md` before adding one |

**Running cost:** about US$20/month (Vercel Pro; Neon Launch would add about US$7 and Resend Pro US$20, neither bought yet), plus Square's per-payment fees. Vercel Spend Management: since 2026-11-28 (owner's OK) the team budget is US$10 of on-demand spend beyond the included credit, **alerts only**: emails at 50%, 75% and 100%, and nothing pauses, because pausing would take production offline. Before that it was US$30 with every project pausing at 100%. Check it with `vercel billing budgets inspect`; never switch pausing back on. Environment variables: `docs/agents/environment.md`.

## 4. Repository structure

```text
src/
  app/
    [locale]/        every page; middleware serves English unprefixed, Chinese under /zh-hk
      admin/         staff panel (schedule home, services, stylists, shifts, payroll, blog, settings, integrations, operations, …)
      book/ appointments/ auth/ kiosk/ booking-terms/ privacy/ …
    actions/         Server Actions by domain ('use server'): booking, admin*, auth, kiosk, …
    services/        business logic: booking, pricing/, deposits + Square, email + outbox, calendars (Fresha, Google), housekeeping
    lib/             shared helpers: session, prisma, rate-limit, booking gate + constants, Square config, calendar links
    api/             cron/, webhooks/ (square, google-calendar), ical/[stylistId], auth/, health, session
  components/        React components by feature (booking, admin, appointments, emails, layout, home, legal, …)
  i18n/              locales, routing helpers, messages/{en,zh}
  middleware.ts      route protection + locale rewrite (a root middleware.ts is never loaded)
  test/              shared fixtures and page tests (tests under src/app/[locale]/ never run)
prisma/{dev,vercel,prod}/   SQLite (local) · PostgreSQL (Vercel; the app's Prisma client) · SQL Server (legacy). Each has its own schema and migrations
docs/agents/         the detailed agent guide (table at the end)
docs/                runbooks (Square, Google Calendar, data erasure) and design specs (superpowers/specs, plans)
scripts/             production build guard, PostgreSQL verification suites, PDF handover builder
infra/               Vercel firewall rules; a dormant AWS fallback (do not deploy)
readme/structure.md  function/component registry: check it before adding a new one
LAUNCH.md            the launch checklist and the last verified production state
```

## 5. Commands

```bash
pnpm dev              # Start dev server (localhost:3000)
pnpm build            # Production build
pnpm lint             # ESLint (core-web-vitals + typescript configs)

# Database (dev - SQLite)
pnpm db:dev:migrate   # Run dev migrations
pnpm db:dev:push      # Push schema changes without migration
pnpm db:dev:studio    # Open Prisma Studio
pnpm db:dev:generate  # Regenerate Prisma client

# Database (Vercel - PostgreSQL via Neon) — the schema the app's Prisma client is generated from
pnpm db:vercel:migrate  # Create a migration; every schema change needs one in all three prisma/*/migrations
pnpm db:vercel:deploy   # Apply migrations. Production applies them itself in its deploy build;
                        # run this by hand (preview env) for the preview database
pnpm db:vercel:studio   # Open Prisma Studio for Vercel DB
pnpm db:vercel:generate # Regenerate the Prisma client (also runs on postinstall)
pnpm db:vercel:push     # Push without a migration — throwaway local databases only, never production or preview

# Database (prod - MS SQL Server, legacy Docker deployment)
pnpm db:prod:migrate  # Create prod migrations
pnpm db:prod:deploy   # Deploy prod migrations

# Tests (CI runs all of these on every PR and every push to main)
pnpm test                    # Every src/**/*.test.ts (node:test + tsx, react-server conditions, TZ=UTC like CI)
pnpm test:square             # The Square deposit subset
pnpm exec tsc --noEmit       # Type check
pnpm test:integration        # Real PostgreSQL suites: they refuse anything but SALON_TEST_DATABASE_URL
pnpm test:booking-lifecycle  #   on localhost with database name salon_test (migrated, disposable)
pnpm test:backend-http       #   — this one also needs `pnpm build` first (it runs `next start`)

# Deployment — production is deployed ONLY by GitHub Actions after CI passes
git push origin main  # (or merge a PR) → .github/workflows/deploy.yml tests, then deploys
# `vercel --prod` locally is refused by scripts/production-build-guard.mjs, and
# Vercel's own git builds are off (`git.deploymentEnabled: false` in vercel.json).
```

## 6. How a change reaches production

1. Work on a branch: `main` deploys. Before pushing, run `pnpm test`, `pnpm exec tsc --noEmit` and `pnpm lint`.
2. **Schema change:** edit all three `prisma/*/schema.prisma` files and add a migration to each `migrations/` folder. Production applies migrations in its deploy build. The **preview database never migrates by itself**: apply each migration by hand (`docs/square-payments-setup.md` §7), or every PR's "Deploy Preview" fails. The Blast Radius hook holds that command until the owner approves it in the terminal.
3. Open a PR. "CI" is the gate; "Deploy Preview" only needs the preview database to be current.
4. Squash-merge with an explicit `--subject`/`--body`. **A skip-CI marker anywhere in the head commit message deploys nothing** (`[skip ci]` and friends, even when quoted). Write "skip-ci marker" in prose. After merging, confirm a `push` run for the new `main` SHA appears in Actions.
5. Deploys on `main` queue one after another and are never cancelled mid-flight. When the `NEON_API_KEY` secret and the `NEON_PROJECT_ID` variable are set, each production deploy first takes a Neon snapshot branch (`predeploy-*`). Rollback: promote an older deployment in Vercel.
6. When behaviour, setup or production facts change, update this guide (`AGENTS.md`, `CLAUDE.md`, `docs/agents/`), `LAUNCH.md` and the customer-facing terms and privacy notice in the same PR.

## 7. Rules that must never break

Each rule has its full story in the linked file.

- **Neon wakes cost money, not queries.** New crons run every 30 minutes or less often, in business hours where possible. The one exception is the 5-minute Fresha watch, which never reaches the database unless a Fresha feed changed (owner decision 2026-10-26); nothing joins it without the same proof. Kill-switches go **above** the first database call. Public pages stay on ISR or the Data Cache. Anything external that polls a route counts as a cron you do not control. → `neon-budget.md`
- **Never return a fallback from inside `unstable_cache`.** It caches the fallback. Let the read throw and fall back outside the cache. → `neon-budget.md`
- **Every Server Action is a public endpoint.** Admin actions call `requireAdmin` / `verifySession` + a role check before any read; customer actions check ownership. `getSession()` checks only the signature: never show or answer from it without `isSessionCurrent`. → `security.md`
- **Money safety.** Square is never called inside a database transaction. Deposit amounts come from the server, never the browser. Outside a production build, only sandbox credentials work. Production booking stays locked without Square production credentials. A refund claims its row before Square is called. → `booking-and-payments.md`
- **Online booking gate.** It fails closed; admin booking paths never call it; beta testers get through only via `assertOnlineBookingReadyFor`. Never write `bookingEnabled` straight into the database: use Admin → Settings. → `booking-and-payments.md`
- **At night only the inbound sync stops (owner decision 2026-11-08).** The import from Fresha/Treatwell pauses out of staff hours; nothing else does. Customers can still request a booking (a feed's age is measured from when the import paused, `calendarFreshnessReference`), staff can always confirm by hand (the three approval paths never call the calendar readiness gate; `refreshCalendarFeedsBeforeApproval` is best-effort for that stylist), and what staff confirm still goes out (the busy feed and the Google push have no hours). → `booking-and-payments.md`
- **Deposit rules (owner decisions).** Customers cancelling 48 hours or more ahead get a full refund; inside 48 hours the deposit is kept. A reschedule the customer asked for inside 48 hours stays kept (`depositLockedAt`). A no-show keeps it. A salon cancellation refunds it. → `booking-and-payments.md`
- **Both languages, always.** Every UI string goes in `src/i18n/messages/en` **and** `zh` (`completeness.test.ts` enforces it). Links use the locale-aware helpers.
- **Monochrome brand.** No blue `#174F7F`, no gold (`brand-monochrome.test.ts`).
- **Calendars.** Cron code invalidates the iCal feeds with `invalidateStylistIcalFeedFromCron()`, because `updateTag` only works in Server Actions. A Google webhook or pull never pushes, or the sync would loop forever. Fresha's busy time goes out only in Treatwell's view of the feed (`&for=treatwell`). Fresha's own URL never carries it, and Treatwell's URL never goes into Fresha. → `architecture.md`
- **CSP `frame-src` keeps `https:`, site-wide.** Square frames the card issuer's 3-D Secure page in our own document; with a host list the bank's page is blocked, and a customer whose bank asks cannot pay (2026-11-19). → `booking-and-payments.md`
- **Never put `routes` + `mitigate` in `vercel.json`.** It challenged every request, which blocked Fresha's iCal pollers. Firewall rules live in `infra/vercel-firewall/`. → `security.md`
- **`lastError` sentences are state keys.** Code reads them back. Never reword one in place; catalogue new ones in `services/operations-messages.ts`.
- **Staff refunds (2026-12-10).** "Refund deposit" in the booking dialog works whatever the booking status, arrived included, and on a cancelled booking whose deposit was kept (goodwill after a late cancellation or no-show; the code gate was CONFIRMED/COMPLETED only until 2026-12-11), through `refundDepositByAdmin` (`actions/admin-deposit-refund.ts`, reason `STAFF_REFUND`): the row is claimed before Square is called, like every refund, and a refunded keep becomes CAPTURED (no longer a keep; the kept rest is never refunded by itself). A full refund made in the Square Dashboard is recorded by the webhook as `SQUARE_DASHBOARD`. Customers are told 2–3 working days, up to 7–10. → `booking-and-payments.md`
- **One bill.** `computeBill` (`services/appointment-bill.ts`) is the only place a bill is added up, and `appointment-bill-loader.ts` the only mapping onto it: the dialog, Admin → Today, My Bookings and the customer record all read through it. Lines staff add never email the customer and a clash only warns staff (owner decision 2026-12-10).
- **Customer tiers (owner decisions 2026-12-10).** Staff set NONE / VIP1 (−10%) / VIP2 (−20%) / CLOSE on any account. The discount is frozen on the booking (`tierAtBooking`, `tierDiscountPercent`, `tierDiscountPence`), never stacks with an NHS/student price, and a later tier change never reprices a booking. A tier customer choosing an NHS/student option pays the cheaper of that price (no tier discount) and the standard option's price less the tier discount (owner 2026-12-10; made true 2026-12-11, `priceForTier`): the difference is frozen as the NHS line's own `tierDiscountPence`, and the tier percent still applies to lines staff add. Admin → Services & Pricing warns, never blocks, when an NHS/student price is not below its standard price (`nhs-price-check.ts`). CLOSE pays no deposit (Square is never called) and still needs staff approval; nothing else is waived: every service, consultations and patch tests included, is at its normal price and paid in the salon (owner 2026-12-11: "it is not free, it is just no booking fee"). Bookings made 2026-12-10/11 that froze 100% on a close customer's consultation keep it on that booked line only, never on lines staff add (`computeBill`, `LEGACY_FREE_BOOKED_LINE_PERCENT`).
- **Reply deadline.** An online request staff have not answered within `SiteSettings.pendingResponseHours` (default 24) lapses and its hold is released, from the notifications cron and housekeeping (no new cron). It still also lapses at the end of the visit, never at its start.
- **Website prices are the salon's own.** `apply-price-catalog.ts` and the seed never overwrite prices without `--force-prices` / `FORCE_PRICES=1` (`docs/pricing/2026-12-10-website-prices-independent.md`).
- **Treatment media** live in a private EU R2 bucket, admin only, with the customer's recorded consent, deleted 24 months after the last visit or on erasure (files first). → `environment.md` (`R2_*`)
- **Usage check only on request (developer decision 2026-12-10).** When the developer asks for a usage or prod check, run `node --env-file=.env scripts/usage-check.mjs` (read-only: Neon CU-h and egress, Resend emails a day and a month) and tell them plainly if any line says UPGRADE (Neon heading past 85 of 100 CU-h, which would suspend the database; Resend past 70 emails a day or 2,500 a month). Never schedule it, never upgrade a plan yourself, and do not raise it unasked. Open items from the 2026-12-10 security review: `LAUNCH.md` §8.
- **Prefer reversible changes.** The owner wants things disabled or hidden, not deleted, unless they explicitly ask.

## 8. Coding conventions

- **Server actions over API routes** for data operations. Place in `src/app/actions/`, use `'use server'` directive.
- **Use Prisma generated types** from `@prisma/client` — never create manual interfaces for database models.
- **Never access env vars at module level** — wrap in async functions for runtime access.
- **Email service uses `import 'server-only'`** — not `'use server'` (internal functions, not client-callable).
- **Every UI string goes in both languages** (`src/i18n/messages/en` and `zh`, admin included; `completeness.test.ts` enforces it). Links go through the locale-aware helpers in `src/i18n/` so a `/zh-hk` visitor stays in Chinese.
- **Use regular `<img>` for external/CDN images**, `next/image` only for local `public/` assets.
- **Tailwind CSS only** for styling. The brand is **monochrome black/white/grey** (client requirement) — never reintroduce the old blue `#174F7F` or gold.
- **readme/structure.md**: Check before creating new functions/components to avoid duplication.
- **Next.js 16 is newer than your training data.** Read the relevant guide in `node_modules/next/dist/docs/` before writing framework code, and heed deprecation notices (the managed block at the end of this file).
- **Tests:** `node:test` + tsx with `--conditions=react-server`, and modules loaded through `src/test/load-server-module.ts` with stubs. Page tests live in `src/test/pages/`, because `node --test` treats `[locale]` in a path as a glob.
- **Match the surrounding code:** its comment density, naming and idiom. Comments explain *why*, often with the owner decision and its date.

## 9. Read before you touch…

| You are about to… | Read |
|---|---|
| change booking, deposits, refunds, reschedules, consultation credit, late arrivals or the go-live gate | `docs/agents/booking-and-payments.md`, then `docs/square-payments-setup.md` |
| touch auth, sessions, sign-in, rate limits, webhooks or the firewall | `docs/agents/security.md` |
| change customer tiers, bill lines, Admin → Today or the reply deadline | `docs/agents/booking-and-payments.md` (`computeBill` is the only place a bill is added up) |
| touch customer records, treatment photos/videos (R2) or email codes | `docs/agents/security.md`, `docs/agents/environment.md` (`R2_*`), `docs/data-erasure.md` |
| add a cron, a public route that reads the database, or change caching | `docs/agents/neon-budget.md` |
| work on email, calendars (Fresha / Google), i18n, crons or the overall design | `docs/agents/architecture.md` |
| add or change an environment variable | `docs/agents/environment.md` |
| need production facts (what is live, IDs, colours, flags) | `docs/agents/production-state.md`, `LAUNCH.md` |
| change Google Calendar sync | `docs/google-calendar-setup.md` |
| erase a customer's data | `docs/data-erasure.md` |

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
