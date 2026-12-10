# Website prices are the salon's own — 2026-12-10

**Owner decision 2026-12-10 (plan `docs/superpowers/plans/2026-12-10-client-requests-plan.md` §5 A1, Q5.2):**
the website's prices are set **directly by the salon in Admin**, deliberately
**lower than Fresha and Treatwell**, and changed there whenever the salon likes.
From now on they **no longer follow Treatwell**. The 2026-09-28 catalogue apply
and the 2026-12-03 Treatwell sync (`2026-12-03-treatwell-price-sync.md`) are
history: do not "sync with Treatwell" again unless the owner asks for it.

> The owner still has to check that the Treatwell and Fresha contracts contain no
> price-parity clause (plan §5 A1). That is a contract question, not code.

## How to change a price

1. Admin → Services → open the option (e.g. "Long Hair - Wash, Haircut & Blow Dry").
2. In the bilingual editor at the top, change **Price**, save the draft, then **Publish**.
   A price-only change can be published straight away (#103).
3. An extra-long composite (long price + surcharge) cannot be priced by itself:
   change its **base** (long) option and the composite follows.

### What happens automatically on Publish

- `applyServicePrice` (`src/app/services/pricing/service-price.ts`) writes the
  new price inside the publish transaction and bumps **`priceVersion`**; every
  composite built on it is re-priced (base + surcharge) and bumped too.
  Publishing the same price again changes nothing.
- **Every public page is refreshed in both languages**: `publishContentAction`
  (`src/app/actions/admin-content.ts`) calls `revalidatePath('/', 'layout')`,
  which Next.js applies to every page and route handler under the root (each
  carries the implicit `/layout` tag) — home, `/services`, every category page,
  `/offers`, stylist pages, the landing page, their JSON-LD and the sitemap,
  under `/en-gb/…` and `/zh-hk/…` alike — plus the `site-settings`,
  `active-offers` and blog Data Cache tags. `/book` and the admin pages are
  dynamic and always read the live price. Pinned by
  `src/app/actions/price-publish-revalidation.test.ts`.
- **Re-quote:** a customer (or staff in the booking dialog) whose page still
  shows the old price is refused with `PRICE_CHANGED` and shown the new price to
  confirm (`QuoteExpectation` / `quoteMatches` in `pricing/quote.ts`; the same
  check runs in the pre-check before the card and in the booking transaction).
- **Deposit:** worked out by the server from the new quote and the live
  Admin → Settings policy (50% today), never from the browser
  (`deposit-quote.ts`). A fixed per-service deposit override is capped at the
  new price.
- The whole chain is pinned by `src/app/services/pricing/price-change-flow.test.ts`.

### What does not change

- **Existing bookings keep their price.** Each appointment carries its own
  frozen `priceAtBooking` and `quoteJson`, and its deposit (held or taken) keeps
  its amount. Confirmations, reminders and My Bookings show the booked price.
- **Texts that quote a price** (below) are content, not prices: update them by
  hand in the same sitting.
- Fresha and Treatwell: their prices are set on those platforms.

## The scripts that used to write Treatwell prices are guarded

Both refuse to change a price a database already holds unless the operator
passes **`--force-prices`** (or sets `FORCE_PRICES=1`). By default they list
what would change and change nothing. The rule lives in
`src/app/services/pricing/price-overwrite-guard.ts` (tested).

- `prisma/price-catalog/apply-price-catalog.ts` — the dry run (default) lists
  "Stored prices this would overwrite" in its console output and report; `--apply`
  refuses while that list is not empty; `--rollback` refuses to restore a price
  over one changed since this tool wrote it. Linking options, VAT wording and
  new options still apply without the flag.
- `prisma/seed.ts` (only ever runs against a disposable local database) — checks
  before deleting anything: if the database already holds services whose prices
  differ from the seed's (or that the seed would delete), it stops. An empty
  database always seeds. Note the seed still builds the **September 2026**
  catalogue prices, not today's.

Never use either to "refresh" production prices: change them in Admin.

## Texts that quote a service price — update them when prices change

The content system has no price placeholder (category pages, FAQs and blog
posts are plain bilingual text), so these are listed rather than generated.
Edit each in Admin (both languages) and keep the mirror files in step.
Amounts are as written on 2026-12-10.

| Where (Admin) | Field | Amounts quoted | Service(s) | Mirror files |
|---|---|---|---|---|
| Admin → Services → category **Haircuts** (`/services/haircuts`) | Meta description (EN + ZH) | children from **£19**; wash, cut & blow dry from **£37** (**£33** Student & NHS) | Children (up to 12) haircut; Short Over Ears - Wash, Haircut & Blow Dry (standard / NHS) | `prisma/content-translations/zh-HK.json` entry `CATEGORY_CONTENT` slug `haircuts` (`source.metaDescription`, `fields.metaDescription`) |
| same page | FAQ 1 answer (EN + ZH) | **£19**, **£37** (**£33**) | as above | same entry, `faqs[0].answer` |
| Admin → Services → category **Perms** (`/services/perms`) | Title (EN + ZH) | "Perms from **£156**" | Cold Perm Half Head | `zh-HK.json` entry `CATEGORY_CONTENT` slug `perms` (`title`) |
| same page | Meta description (EN + ZH) | from **£156** (cold perm half head), **£299** (digital perm) | Cold Perm Half Head; Paimore Hot Perm | same entry, `metaDescription` |
| same page | FAQ 1 answer (EN + ZH) | half head **£156**, full head **£195**, Paimore **£299**, below shoulders adds **£24** | Cold Perm Half / Full Head; Paimore Hot Perm; Perm Under Shoulder Add-on | same entry, `faqs[0].answer` |
| Admin → FAQs, key `services-master`: "How much does a haircut cost at Harbour Hair Salon?" | Answer (EN + ZH) | from **£19** | Children (up to 12) haircut (cheapest haircut) | `zh-HK.json` entry `FAQ` (`services-master`, same question); `scripts/seed-faqs.ts` line 86 (English seed) |
| Admin → FAQs, key `services-master`: "Do I need a patch test before colouring?" | Answer (EN + ZH, as published) | patch test **£15** | Consultation & Patch Test | `zh-HK.json` entry `FAQ` (`services-master`, same question). The English seed in `scripts/seed-faqs.ts` names no price |

FAQ answers ship inside `FAQPage` JSON-LD, so a stale amount there can show in
Google results: check those first.

Not tied to a service price (leave as they are): the blog post
`best-hair-salon-leeds-what-to-look-for` section 6 ("a £35 haircut becomes an
£85 one", an illustration of "from £X" pricing); admin help texts and code
comments that give example amounts; the consultation fee in
`services/consultation-routing.ts`, which is a comment (the fee itself is the
Consultation services' price in Admin).

No price is hard-coded in `src/i18n/messages/**` or in components: every price
shown on the site is rendered from the service rows (`formatGBP`).
