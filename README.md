# Harbour Hair Salon

A bilingual Next.js 16 website for Harbour Hair Salon in Leeds, in English and Traditional Chinese (`/zh-hk`). It is live at https://www.harbourhair.co.uk.

It offers:
- online booking **requests** that the salon confirms, with optional Square card deposits;
- customer appointment management with Google Calendar links and `.ics` files;
- an admin panel and a staff kiosk;
- availability exchanged with Fresha through iCal busy feeds;
- a two-way sync with the salon's own Google Calendar diary, mirrored in the admin schedule.

It runs on Vercel with Neon PostgreSQL 18 in London.

## Status (2026-12-11)

- **Online booking is open to the public** since 2026-11-10 21:34 UTC (Admin → Settings). Square production keys and the webhook are set; the deposit is 50% (both consultations £15), held at request and taken when staff confirm. The £0.01 test deposit was removed on 2026-11-09. Full dated record: [docs/agents/production-state.md](docs/agents/production-state.md).
- **December client requests, live since 2026-12-10** (#105, [plan](docs/superpowers/plans/2026-12-10-client-requests-plan.md)): staff deposit refunds from any status, customer tiers (VIP1 −10%, VIP2 −20%, CLOSE with no deposit), Admin → Today, bill lines staff add, customer treatment records with consent-gated photos/videos, guest booking that resumes after sign-in with a 6-digit email code, a 24-hour reply deadline for requests, a WhatsApp button in place of the Fresha/Treatwell buttons, and a hair length guide. Then #107 (email-code limits, safe media deletion, an on-request usage check) and #108 (tiers set on Admin → Customers).
- **Waiting on the owner:** the Cloudflare R2 bucket and its four `R2_*` variables on Vercel Production. Until they are set, the customer record works but refuses uploads ([LAUNCH.md](LAUNCH.md) §7). The security review's open items (admin second factor, backups, account ownership, ICO fee) are in [LAUNCH.md](LAUNCH.md) §8.
- **Not yet seen working in production:** guest sign-in at the confirm step, a photo upload and a real staff refund. Each is covered by unit and integration tests.
- **Usage (2026-12-11):** Neon projected at 65 of the free 100 CU-h for December; Resend's busiest day 5 of 100 emails. Both on Free, by the owner's decision.
- **Calendars:** Funky, Ivan and Lox swap busy time with Fresha both ways. Treatwell reads each stylist's busy feed through its own URL (`&for=treatwell`, which adds Fresha's time); Treatwell bookings reach the website only when staff copy them into the HarbourHair diary (red `TW`, risk accepted 2026-10-25). The salon's Google Calendar ("HarbourHair") syncs both ways and is mirrored in Admin → Schedule. Shania is hidden from the website and not sold on Fresha.
- **Switched off until the salon is ready:** the late-arrival rule (Admin → Settings, after briefing staff).
- The remaining owner steps are in [LAUNCH.md](LAUNCH.md).

## What it does

**Customers**
- Browse services and pricing, stylists, the blog, offers and reviews. Every page exists in both languages.
- Services that need a consultation (colouring, perms) show a "From £X" price, confirmed at the consultation. The consultation's fee comes off that treatment if it goes ahead within 6 months. Styling can be booked directly.
- NHS and student prices need proof of eligibility at the appointment. The offer and discount-code terms are on `/offers` and `/booking-terms`.
- Register or sign in with email + password or Google. A confirmed email address is needed before booking, and before viewing or changing a booking.
- Choose a service, stylist and time before signing in; the booking resumes where it left off after email or Google sign-in. A new email account confirms with a 6-digit code.
- Request a booking: at least 2 hours ahead, and the salon confirms it. A request the salon has not answered within 24 hours (Admin → Settings) lapses and the card hold is released. Services that need a consultation are booked as a "Consultation" or "Consultation & Patch Test" (£15; colour needs the patch test at least 48 hours before); staff then book the treatment in Admin, with the £15 taken off.
- When deposits are on, the card is only **held** at request time. It is charged when the salon confirms, and released if the request is declined, withdrawn or lapses. A confirmed booking cancelled **48 hours or more** before it starts gets the deposit back in full; cancelled later, or missed, the deposit is kept (owner decision 2026-10-18; My Bookings says which before the customer confirms). If the salon cancels, the deposit is refunded.
- When the late-arrival rule is on, a confirmed booking not marked Arrived 15 minutes after its start is cancelled and its deposit kept (staff also mark customers who phone ahead). The salon can restore it within 24 hours.
- View and cancel bookings (24 hours or more ahead online; the deposit is refunded only 48 hours or more ahead), and request a reschedule. My Bookings shows the bill, including lines staff added.
- Customers on a tier get its discount automatically: VIP1 10% off, VIP2 20% off (never on top of an NHS/student price), and CLOSE pays no deposit. The discount is fixed when the booking is made.
- Emails (the short set, 2026-10-18): the confirmation, a reminder (only for a booking confirmed at least 24 hours before it starts), and an email for each change, cancellation or request the salon could not confirm. No "request received" or review-invitation emails.
- Add confirmed bookings to Google Calendar or download an `.ics` file.
- Read the [privacy notice](https://www.harbourhair.co.uk/privacy) and the [booking terms](https://www.harbourhair.co.uk/booking-terms).

**Salon staff (admin)**
- **Today:** the day's visits, in-salon payments and takings, and the headline stats.
- **Schedule:** confirm or decline requests, mark visits completed, and take, refund or keep deposits. A deposit can be refunded from any status (arrived included) without cancelling; a full refund made in the Square Dashboard is recorded too.
  - Add or change bill lines on a booking (a clash with the next booking only warns staff; the customer is not emailed).
  - Mark customers **Arrived**, and restore a late-arrival cancellation.
  - Drag or resize bookings; the calendar asks before saving the move.
  - Apply consultation credit when booking a treatment.
  - Fresha time shows as "Blocked" or "Fresha booking".
- **Content and pricing:** services & pricing (with per-service deposits), stylists, blog, FAQs, offers, discounts and reviews.
- **Staff:** shifts, timesheets and payroll.
- **Customers:** every customer with their tier (filters for VIP 1, VIP 2 and Close) and their record: notes, consent, allergy/patch-test notes and treatment photos/videos (private EU R2 storage, deleted 24 months after the last visit or on erasure).
- **Users:** administrators, headline stats and customer data erasure.
- **Site settings:** the booking switch, beta testers (accounts that may book online while booking is closed), the deposit policy, the reply deadline and the late-arrival rule.
- **Integrations:** Fresha calendar connections, setup readiness, and the Google Calendar status with "Sync now", "Clear Google busy time and diary copy" and the diary colours.
- **Operations:** diagnostics, background jobs and payments needing attention.
- **Staff kiosk** on a shared salon device.

**Background**
- Five Vercel crons:
  - reminders, plus the daily "needs attention" email;
  - email delivery, which also lapses requests past the reply deadline;
  - the Fresha watch (every 5 minutes in opening hours; imports a Fresha feed only when it changed);
  - calendar sync, which also runs the late-arrival rule and the Google Calendar retries;
  - daily housekeeping: retention clean-up (treatment media included), lapsing unanswered requests, Square reconciliation and the daily Google Calendar run.
- A signed Square webhook at `/api/webhooks/square`.
- A token-checked Google Calendar webhook at `/api/webhooks/google-calendar`.

## Production behaviour

- Website bookings are requests until the salon confirms them.
- Online booking opens only when every check in `assertOnlineBookingReady` (`src/app/lib/booking-maintenance.ts`) passes:
  - Square production credentials, in production builds;
  - `NOTIFICATIONS_ENABLED=true`;
  - the Admin → Settings booking switch;
  - calendar readiness;
  - a passing Admin → Operations diagnostics run.
- **Beta booking:** while it is closed, a signed-in account listed in Admin → Settings → Beta testers still gets the online flow (it needs the Square production keys and calendar readiness, not the switch or notifications), and only that tester's booking emails are sent.
- Deposits: 50% of the booked option's price (half a penny rounds up), or a per-service fixed amount (both consultations: £15); the card is held at request time and charged only when staff confirm.
- Calendar connections exchange iCal busy periods.
  - Fresha works both ways.
  - Treatwell can only import, because it has no export feed.
  - They never create marketplace orders, payments or refunds, and never relay one marketplace's events into another.
- Google Calendar sync (when switched on) uses the salon's primary "HarbourHair" calendar, its real diary.
  - Every website booking is written to it, in its stylist's Google colour.
  - Admin → Schedule shows the diary with Google's titles and colours, read-only.
  - An event in a stylist's colour, or naming a stylist (leave), blocks that stylist; those blocks also go out in the Fresha busy feed.
  - An event in the no-stylist colour (a walk-in) takes a chair: online booking keeps a stylist free for it. Only stylists ticked "Takes walk-ins" in Admin → Stylists count (an assistant is unticked). It is never sent to Fresha.
  - Admin → Stylists → "Show on website": a hidden stylist is not on the public pages and cannot be booked online (nor through "Anyone"), but stays in Admin, the diary and staff bookings. Admin → Employees → "Also add as stylist" makes a hidden, linked stylist for a new member of staff.
  - Any other event is a note and blocks nothing. "Show as available" is ignored.
  - Edits to the website's own events in Google are reverted.
  - It runs on Vercel Production only, never on previews.
- Booking emails wait in an outbox and are only sent while `NOTIFICATIONS_ENABLED=true` (beta testers' bookings excepted). One online booking sends 3: the salon's alert, the customer's confirmation and (usually) a reminder; the request and reschedule-request acknowledgements and the review invitation are retired (`RETIRED_CUSTOMER_EMAIL_KINDS`). Account emails (verification, password reset) go out at once. Preview deployments only email the addresses in `PREVIEW_EMAIL_ALLOWLIST`, because the preview database is a copy of production.
- Production is deployed **only** by [GitHub Actions](.github/workflows/deploy.yml) after CI passes on `main`.
  - The production build applies PostgreSQL migrations first. Preview builds skip them, so new migrations are applied to the preview database by hand.
  - Runs on `main` queue, and the newest commit deploys last.
  - A head commit message containing a skip-CI marker deploys nothing. Check squash-merge bodies for one.

## Documentation

| Document | What it covers |
|---|---|
| [LAUNCH.md](LAUNCH.md) | Launch checklist and the last verified production state |
| [CLAUDE.md](CLAUDE.md) / [AGENTS.md](AGENTS.md) | The agent guide: what the project is, stack, structure, commands, workflow and the rules that must not break |
| [docs/agents/](docs/agents/) | The guide's detail: architecture, booking and payments rules, security, Neon budget, environment variables, production state |
| [docs/square-payments-setup.md](docs/square-payments-setup.md) | Square runbook: sandbox setup, acceptance tests, go-live, staff operations |
| [docs/google-calendar-setup.md](docs/google-calendar-setup.md) | Google Calendar runbook: Google Cloud and calendar setup, diary colours and names, the switch to HarbourHair, Vercel variables, first run, changing the calendar, secret rotation, turning it off |
| [docs/data-erasure.md](docs/data-erasure.md) | Customer data erasure procedure (treatment records and R2 media included) |
| [docs/superpowers/plans/2026-12-10-client-requests-plan.md](docs/superpowers/plans/2026-12-10-client-requests-plan.md) | The December 2026 client requests: decisions, design and the deferred stack analysis (§7) |
| [docs/pricing/](docs/pricing/) | Price records; website prices are the salon's own and the catalogue script never overwrites them without `--force-prices` |
| `scripts/usage-check.mjs` | Read-only Neon and Resend usage check, run only on request (`node --env-file=.env scripts/usage-check.mjs`) |
| [docs/superpowers/specs/](docs/superpowers/specs/) | Design specs: [card deposits](docs/superpowers/specs/2026-10-13-square-deposits-design.md), [late-arrival auto-cancel](docs/superpowers/specs/2026-10-16-late-arrival-auto-cancel-design.md), [consultation credit and pricing](docs/superpowers/specs/2026-10-16-consultation-credit-pricing-ux-design.md), [Google Calendar sync](docs/superpowers/specs/2026-10-16-google-calendar-two-way-sync-design.md), [Google diary mirror](docs/superpowers/specs/2026-10-17-google-diary-colour-mirror-design.md) |
| [readme/square-acceptance-2026-10-14.md](readme/square-acceptance-2026-10-14.md) | Square sandbox acceptance record (2026-10-14/15, and the 2026-10-17/18 run on `main`) |
| [readme/structure.md](readme/structure.md) | Function and component registry |
| [readme/production-readiness-rollout-cantonese.md](readme/production-readiness-rollout-cantonese.md) | Rollout record (Cantonese) |
| [readme/backend-security-operations.md](readme/backend-security-operations.md) | Administrator bootstrap, recovery, signing-key rotation, kiosk revocation, database maintenance. Its MFA steps describe dormant code: admin MFA stopped being required in `e9f3a25`. |
| [readme/upgrade-verification-2026-09-16-cantonese.md](readme/upgrade-verification-2026-09-16-cantonese.md) | The 2026-09-16 upgrade verification report |

### Salon handover

Use the [fillable Cantonese PDF](output/pdf/harbour-hair-salon-handover-fillable.pdf) for:
- the salon visit;
- account invitations;
- staff schedules;
- calendar evidence;
- launch acceptance.

Save a separate completed copy. Never put passwords, API keys, private calendar URLs or completed customer forms in Git. The PDF builder lives in `scripts/pdf/`. It needs ReportLab, pypdf, fontTools and an embeddable CJK font. Only the blank master belongs in this repository.

## Development and verification

Use Node.js 24 LTS (`nvm use`) and pnpm 10.34.10. CI reads `.nvmrc`, and `packageManager` pins the pnpm version. Install with `pnpm install --frozen-lockfile`. Database, test and deploy commands are in [CLAUDE.md](CLAUDE.md#commands).

```bash
pnpm lint
pnpm test                 # all unit tests
pnpm test:square          # the Square deposit subset
pnpm exec tsc --noEmit
pnpm build                # needs a database for page data
```

The PostgreSQL suites are `pnpm test:integration`, `pnpm test:booking-lifecycle` and `pnpm test:backend-http`.
- They accept only a disposable, migrated localhost database named `salon_test`, through `SALON_TEST_DATABASE_URL`. Never use production or preview credentials.
- `test:backend-http` also needs `pnpm build` first.
- CI runs all of the above against PostgreSQL 18 on every pull request to `main` and on every push to `main`.
