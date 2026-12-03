# Treatwell price sync — 2026-12-03

The owner updated every price on Treatwell and asked for the website's default
service prices to match. Applied straight to the production database on
2026-12-03 in one serializable transaction (dry run first), the way
`applyServicePrice` does it: each changed row got `priceVersion + 1`, so a
customer holding an old quote is asked to confirm the new price. Existing
appointments keep their own frozen amounts. Changed rows carry
`priceSource = treatwell:2026-12-03`. One `SERVICE.PRICE_SYNC` audit event lists
every change.

Source: the public Treatwell venue page (`window.__state__` menu), read
2026-12-03. All amounts are the "VAT excluded" figures, as before.

`prisma/price-catalog/treatwell-2026-09-28.ts` is the record of the September
apply and was not rewritten. Local seeds still build September prices.

## Changed (31 options)

| Service option | Was | Now |
|---|---:|---:|
| Long Hair - Wash, Haircut & Blow Dry | £49 | £50 |
| Full Head Colour & Blow Dry - Short Hair | £121 | £156 |
| Full Head Colour & Blow Dry - Short Hair (NHS) | £109 | £144 |
| Full Head Colour & Blow Dry - Medium Hair | £145 | £182 |
| Full Head Colour & Blow Dry - Medium Hair (NHS) | £131 | £168 |
| Full Head Colour & Blow Dry - Long Hair | £157 | £208 |
| Full Head Colour & Blow Dry - Long Hair (NHS) | £142 | £192 |
| Full Head Colour & Blow Dry - Extra Long Hair (long + "Adds Extra Long", £37 → £40) | £194 | £248 |
| Full Head Colour & Blow Dry - Extra Long Hair (NHS) (long NHS + £40) | £179 | £232 |
| Full Head Highlights & Blow Dry - Short Hair | £211 | £225 |
| Full Head Highlights & Blow Dry - Short Hair (NHS) | £196 | £204 |
| Full Head Highlights & Blow Dry - Long Hair | £278 | £322 |
| Full Head Highlights & Blow Dry - Long Hair (NHS) | £251 | £288 |
| Partial Highlights & Blow Dry - Short Hair | £182 | £225 |
| Partial Highlights & Blow Dry - Short Hair (NHS) | £165 | £204 |
| Partial Highlights & Blow Dry - Long Hair | £278 | £322 |
| Partial Highlights & Blow Dry - Long Hair (NHS) | £251 | £288 |
| Balayage, Haircut & Blow Dry (Adult) | £339 | £363 |
| Balayage, Haircut & Blow Dry (NHS) | £303 | £330 |
| Cold Perm Half Head | £157 | £156 |
| Cold Perm Full Head | £194 | £195 |
| Hair Correction | £242 | £299 |
| Keratin Treatment | £242 | £299 |
| Paimore Hot Perm | £242 | £299 |
| Dr.Jr. TOKIO Inkarami System Treatment | £154 | £169 |
| Dr.Jr. TOKIO Inkarami System Treatment (NHS) | £143 | £156 |
| Shampoo & Blow Dry - Short Over Ears | £30 | £23 |
| Shampoo & Blow Dry - Short Over Ears (Student & NHS) | £25 | £20 |
| Shampoo & Blow Dry - Long Over Ears | £40 | £39 |
| Shampoo & Blow Dry - Extra Long Hair | £50 | £45 |
| Shampoo & Blow Dry - Extra Long Hair (NHS) | £45 | £40 |

## Unchanged

- Already matching Treatwell: Short Over Ears haircut £37 / £33, Long Hair NHS £45,
  Extra Long haircut £56 / £51, Children £19 / £22 / £28, Shampoo Long NHS £35.
- **Half Head Highlights & Blow Dry** (£181 / £164 short, £218 / £196 long) is no
  longer on the Treatwell menu. Owner decision 2026-12-03: keep it listed at
  these prices.
- Not on Treatwell, left alone: Consultation £15, Consultation & Patch Test £15,
  Heat Set Add-on £10, Perm Under Shoulder Add-on £24, the hidden NHS perm rows.
- Treatwell's "Patch Test Can camp after Color of Perm" (now £10) and
  "Special Set Add-on" £20 still have no site counterpart (owner, 2026-09-28).

## Also changed

- **Pending admin draft** on Full Head Colour - Short Hair: its price was £120.
  Set to £156 (owner decision), so publishing it later cannot undo the sync. Its
  text is untouched.
- **Perm page text** (`/services/perms`, both languages, revision 2 → 3) quotes
  prices: £157 → £156, £194 → £195, £242 → £299. `zh-HK.json` is synced in this
  PR.
