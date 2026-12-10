# Customer data erasure (UK GDPR right to erasure)

How to honour a customer's request to delete their personal data. The tool is
**Admin → Users → "Erase a customer's personal data"** (server action
`eraseCustomerData` in `src/app/actions/admin-erasure.ts`).

## Deadline

Answer within **one month** of receiving the request (the ICO allows two more
months only for complex or numerous requests, and you must tell the customer
within the first month). No fee. ICO guidance:
<https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/individual-rights/right-to-erasure/>

## Procedure

1. **Check it is really them.** Reply to the email address on file, or call the
   phone number on file. Do not erase on a request you cannot link to the account.
2. **Cancel their upcoming bookings first** (Schedule → open the booking →
   Cancel booking). The tool refuses while any PENDING or CONFIRMED booking is
   still ahead, so no appointment is left with no way to reach the customer.
3. **Erase:** Admin → Users → search their name, email or phone → **Erase data**
   → type their email address (or `ERASE` for a phone booking with no email) →
   OK. A typo erases nothing.
4. If the message says the address could **not be removed from the marketing
   list**, remove it by hand in Resend (Audiences → the salon's audience).
5. **Erase the copies the website cannot reach** (see "Outside this tool").
6. **Record it** (see "Record").

## Before the transaction: treatment photos and videos

The customer record's photos and videos (Admin → Customers, plan §4) are files in
private object storage (Cloudflare R2), not in the database. Once the request
passes every check below (not an administrator, not already erased, the typed
confirmation matches, no upcoming booking), the tool deletes **every** stored
file of the customer's treatment records, ones staff had already deleted
included, each up to three tries. Only when storage has confirmed all of them
does the database transaction run. If any file could not be deleted, or no
storage is configured while the customer has files, **nothing is erased** and
the admin is told how many failed: try again a few minutes later (nothing is
ever skipped silently). While a photo or video is still uploading (its 5-minute
upload link still works) nothing is deleted either, and the admin is told to
try again in a few minutes: a file arriving after the erasure could never be
found again (security review 2026-12-10). If a photo was added between the file deletion and the
transaction, the erasure stops with "changed" and a retry deletes it too.

## What the tool does (one database transaction)

| Data | Result |
|---|---|
| Name | `Erased customer` |
| Email | `erased-<id>@erased.invalid` — undeliverable; nothing is ever queued for it again. The real address is free, so the person can register again as a new customer. |
| Phone, email-verified date, language | Cleared |
| Password | Replaced by the hash of a random secret nobody holds |
| Sessions | Ended (session version bumped) |
| Google sign-in link, password-reset links | Deleted (email-verification links are signed for the old address, so they stop working) |
| MFA secrets / recovery codes | Cleared (customers do not normally have them) |
| Treatment records (what was done, colour formula, notes) and their photo/video rows | Deleted (the files were deleted from storage first, above) |
| Long-term customer notes, photo/video consent | Cleared |
| Notes and email language on their appointments | Cleared |
| Queued and sent email copies (notification outbox) | Unsent mail is cancelled (`SKIPPED`); every stored copy is emptied (`{}`) |
| Google Calendar copies of their bookings | Marked for re-rendering in the same transaction and rewritten with the anonymised name, without phone or notes; the calendar-sync cron retries any that Google could not take (when the sync is on, `docs/google-calendar-setup.md`) |
| Resend marketing audience | Contact removed, if `RESEND_AUDIENCE_ID` is configured |
| Audit trail | `USER.ERASED` event: who, when, which account id, and counts only (including `treatmentRecords` and `mediaFiles`) |

It refuses: administrator accounts, your own account, an account already
erased, and customers with upcoming PENDING/CONFIRMED bookings.

## What is kept, and why

(Their reviews are deleted, not kept: the privacy notice keeps a review only
while the account is open, and review text plus the visit details can identify
someone.)

- **The account row itself, anonymised.** Every appointment points to it;
  deleting it would cascade-delete the salon's appointment history.
- **Appointments** (date, service, stylist, duration, price, status). These are
  the salon's business records (takings, stylist pay, disputes), now linked to
  "Erased customer" instead of a person.
- **Payment records** (`PaymentAttempt` / `PaymentRefund`: deposit amounts, status, dates and
  Square's references) — accounting records the salon must keep (privacy notice: up to 6 years
  after the payment). They hold no name, email or card details of their own and stay linked to
  the anonymised account.
- **Consultation credit** (`Appointment.consultationCreditPence` and `consultationCreditFromId`: an
  amount and a link to another appointment). They hold no personal data of their own, so erasure
  leaves them with the appointment records they belong to.
- **Delivery log rows** (email type, status, times) without any content.
- **Audit events** — they never contain personal data.

## Outside this tool (do these by hand)

- **Google Calendar**: the re-rendered copies carry no personal data once the cron has run;
  check Admin → Integrations → Google Calendar shows no "Bookings Google would not take".
  Copies of appointments over 12 months old are deleted by housekeeping anyway. Google
  keeps deleted events in its own trash for a short while.
- **The salon diary** (the staff's own events in the HarbourHair Google Calendar, and the
  website's copy of them on Admin → Schedule): their titles are typed by staff and are not
  linked to any account, so erasure cannot find them. If the customer asks, remove their name
  and phone number from those Google events by hand (search the calendar for them). The
  website's copy follows at the next pull, and each entry is deleted 30 days after it ends
  anyway (`docs/google-calendar-setup.md` §8).
- **Preview database** (Neon project `harbour-hair-preview-lhr`): it is a copy of
  production taken 2026-09-30 **with real customer data**. Run the same erasure
  on the preview deployment, or refresh the preview copy from production after
  erasing.
- **Fresha / Treatwell**: if they booked through a marketplace, delete them from
  that platform's client list too. Imported busy blocks can carry Fresha event
  titles; they are not linked to the account and housekeeping deletes them 30
  days after the event.
- **Square**: a customer who paid a deposit also appears in the salon's Square account (the
  payment with the card's brand and last digits, and possibly the name and email sent with the
  card for verification). Square keeps payment records under its own legal duties; ask Square
  support what it can erase, and tell the customer that Square holds that copy under its own
  privacy notice.
- **Mailboxes**: salon alert emails (`SALON_NOTIFY_EMAIL`) contain the
  customer's details — delete them. Resend keeps its own sent-email log for its
  retention period.
- **Anything else**: phone/WhatsApp contacts, paper notes, exported files.
- **Photo storage (R2)**: deleted objects are gone at once; R2 keeps no bin. Photos and
  videos staff saved elsewhere (their phone's camera roll, WhatsApp) must be deleted by hand.
- **Retention**: even without a request, treatment records, photos and videos are deleted by
  the daily housekeeping run 2 years after the customer's last visit (privacy notice).
- **Backups**: Neon's restore history ages out by itself. The pre-deploy
  snapshot branches (`predeploy-*`, made by the deploy workflow when
  `NEON_API_KEY` is set) are full copies of production; they are pruned after
  14 days (newest three at most). If production is ever restored from either —
  a point in time or a snapshot taken before an erasure — re-apply every
  erasure in the log.

## Record

Keep an erasure log **outside the website** with the salon's data-protection
records (for example a spreadsheet next to the client documents): date
received, how identity was checked, date completed, who did it, any copy that
could not be erased and why. Do not copy the erased data into the log — the
account id from the `USER.ERASED` entry (Admin → Operations → audit) is enough
to show it was done.
