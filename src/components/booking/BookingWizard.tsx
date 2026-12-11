'use client';

import { Stylist } from '@prisma/client';
import type { ClientPublicService } from '@/app/services/public-service-select';
import type { ClientOffering, PriceListEntry } from '@/app/services/pricing/public-catalog';
import { requiresEligibilityProof } from '@/app/services/pricing/eligibility';
import { format, addDays, startOfToday } from 'date-fns';
import { useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import Link from '@/i18n/link';
import { fetchBookingDays, submitBooking, type ClientQuote } from '@/app/actions/booking';
import { previewBookingQuote, type BookingQuotePreview } from '@/app/actions/booking-quote';
import type { BookingDay } from '@/app/services/booking-days';
import { DayChip, TimeSlotGrid, UnavailableDayBlock } from './DayAvailability';
import { BookingClosedNotice, type BookingClosedContact } from './BookingClosedNotice';
import { isBookingClosedAnswer } from './closed-answer';
import { reconcileSelection } from './reconcile-selection';
import { DepositCardForm } from './DepositCardForm';
import { DepositRows, DepositTerms, PaymentUnavailableNotice } from './DepositSummary';
import { PENDING_RESPONSE_HOURS_DEFAULT } from '@/app/lib/pending-reply';
import { TierNoDepositNotice, TierPriceRows } from './TierPriceRows';
import { depositVerificationDetails, SQUARE_TOKENIZE_TIMEOUT_MS, SquareTimeoutError, withTimeout, type DepositCard, type DepositPayer, type SquarePublicConfig } from './square-web-payments';
import { thrownReport } from '@/app/lib/card-check-report';
import { sendCardCheckFailure } from './card-check-client';
import { afterDepositAnswer, PAYMENT_ANSWER_CODES, reusableSubmission, submissionFingerprint, type DepositSubmission } from './deposit-submission';
import { ANY_STYLIST_ID, BOOKING_DAYS_MAX, CONSULTATION_CREDIT_MONTHS, MIN_BOOKING_NOTICE_MINUTES, ONLINE_CANCEL_NOTICE_HOURS, isDepositRefundableOnCancel, meetsMinimumNotice } from '@/app/lib/booking-constants';
import { resolveSalonDateTime, salonDateKey } from '@/app/services/salon-time';
import { resolveConsultationTarget } from '@/app/services/consultation-routing';
import { useLocale, useT } from '@/i18n/client';
import { useDraftState, clearDraft } from '@/i18n/draft-store';
import { CONTACT_PHONE_MAX_LENGTH, normalizeContactPhone } from '@/app/lib/phone';
import { formatCalendarDay } from '@/i18n/dates';
import { Duration, OptionLabel, PriceFinePrint, SurchargeBreakdown, useCategoryLabel, useFormatPrice, useFormatServicePrice } from '@/components/pricing/PriceParts';
import { HairLengthChart } from '@/components/pricing/HairLengthChart';
import { BookingAccountGate } from './BookingAccountGate';
import { needsAccountStep, type BookingAccount } from './booking-account';
import { NearestTimes } from './NearestTimes';
import { nearestFreeTimes } from './nearest-times';
import { useWizardUrlState } from './useWizardUrlState';
import { parseWizardQuery, wizardQueryParams, type WizardSelection } from './wizard-url-state';
import { bookingStripDays, wizardQueryRules } from './wizard-query-rules';
import { localizeHref } from '@/i18n/paths';

// Services reach the browser through the public select, so this type must
// stay narrower than the full Service row (see app/services/public-service-select.ts).
type ClientService = ClientPublicService;

// Only the public-safe fields the page passes down (never the full Stylist row,
// which carries the secret treatwellIcalUrl). `translated`: the role line is in
// the page's language (false = the English role is shown, marked lang="en").
type PublicStylist = Pick<Stylist, 'id' | 'name' | 'role' | 'imageUrl'> & { translated: boolean };

type Step = 'SERVICE' | 'STYLIST' | 'DATE' | 'CONFIRM';

interface BookingWizardProps {
  services: ClientService[];
  offerings: ClientOffering[];
  categories: { category: string; entries: PriceListEntry[] }[];
  stylists: PublicStylist[];
  /**
   * How to book if online booking closes while the wizard is open (the nightly
   * pause, or staff switching it off) — what /book itself shows when closed.
   */
  closedContact: BookingClosedContact;
  /**
   * Card deposits: Square's public values (null = this site cannot take one
   * now) and the account holder Square verifies the card against.
   */
  payment?: { square: SquarePublicConfig | null; payer: DepositPayer };
  /** The phone saved on the account, pre-filling the contact number every booking needs. */
  customerPhone?: string | null;
  /** Hours the salon has to answer a request before it lapses (SiteSettings.pendingResponseHours, 2026-12-10). */
  replyHours?: number;
  /**
   * Guest booking (plan §5 A0, 2026-12-10): null = signed out, so the confirm
   * step asks them to sign in; `verified: false` asks for the emailed code.
   * Omitted: the account may book (older callers).
   */
  account?: BookingAccount;
  /**
   * The signed-in account's id (null signed out). The price and deposit are
   * quoted for whoever is signed in (their tier), and signing in at the confirm
   * step keeps this same wizard mounted (router.refresh), so a new id quotes
   * again rather than keep the guest's list price (review 2026-12-11).
   */
  customerId?: string | null;
  /** The choices /book read from its URL, already checked against the catalogue (wizard-url-state.ts). */
  initial?: WizardSelection | null;
}

const STEPS: Step[] = ['SERVICE', 'STYLIST', 'DATE', 'CONFIRM'];
const DRAFT = 'booking-wizard';
const NO_PAYMENT: NonNullable<BookingWizardProps['payment']> = { square: null, payer: { name: null, email: null } };

/** Reached through routing (consultation gates), never browsed directly. */
const isRoutingTarget = (service: ClientService) => service.isConsultation || service.isPatchTest;
/** Can be picked in the wizard: bookable, or a consultation-routed service whose price is shown. */
const isSelectable = (service: ClientService) => service.isBookable || service.requiresConsultation;

export function BookingWizard({ services, offerings, categories, stylists, closedContact, payment = NO_PAYMENT, customerPhone = null, replyHours = PENDING_RESPONSE_HOURS_DEFAULT, account, customerId = null, initial = null }: BookingWizardProps) {
  const t = useT('booking');
  const tp = useT('pricing');
  const tc = useT('common');
  const tt = useT('tiers');
  const locale = useLocale();
  const formatPrice = useFormatPrice();
  const formatServicePrice = useFormatServicePrice();
  const categoryLabel = useCategoryLabel();

  // The choices in the URL (/book?service=…&step=…, plan §5 A0), checked
  // once more against this browser's date strip; a stale value drops back a step.
  const queryRules = useMemo(() => wizardQueryRules({ services, stylistIds: stylists.map((stylist) => stylist.id), isDate: (day) => bookingStripDays().includes(day) }), [services, stylists]);
  const [start] = useState(() => (initial ? parseWizardQuery(new URLSearchParams(wizardQueryParams(initial)), queryRules) : null));

  // Everything the customer has chosen survives a language switch (in memory
  // only — see i18n/draft-store.ts). Server lookups (slots, colour gate) are
  // simply fetched again for the restored selection.
  const [step, setStep] = useDraftState<Step>(`${DRAFT}:step`, () => start?.step ?? 'SERVICE');
  const [selectedServiceId, setSelectedServiceId] = useDraftState<string | null>(`${DRAFT}:service`, () => start?.serviceId ?? null);
  const [selectedStylistId, setSelectedStylistId] = useDraftState<string | null>(`${DRAFT}:stylist`, () => start?.stylistId ?? null);
  const [selectedDay, setSelectedDay] = useDraftState<string>(`${DRAFT}:day`, () => start?.date ?? format(startOfToday(), 'yyyy-MM-dd'));
  const [selectedTime, setSelectedTime] = useDraftState<string | null>(`${DRAFT}:time`, () => start?.time ?? null);
  // Set when the customer picked a consultation-gated service. Holds the ORIGINAL
  // service so we can label the consultation and record intent on submit.
  const [consultationOriginId, setConsultationOriginId] = useDraftState<string | null>(`${DRAFT}:origin`, () => start?.originId ?? null);
  // The gate panel for the service the customer just clicked (before they confirm).
  const [pendingGateId, setPendingGateId] = useDraftState<string | null>(`${DRAFT}:gate`, null);
  const [openOfferingId, setOpenOfferingId] = useDraftState<string | null>(`${DRAFT}:offering`, null);
  const [pendingOptionId, setPendingOptionId] = useDraftState<string | null>(`${DRAFT}:option`, null);
  const [searchTerm, setSearchTerm] = useDraftState(`${DRAFT}:search`, '');
  // Only categories with something the customer can pick (the Consultation
  // category holds just a routing target, which is never browsed).
  const browsable = useMemo(() => categories
    .map((group) => ({
      ...group,
      entries: group.entries
        .map((entry): PriceListEntry | null => {
          if (entry.kind === 'single') return isRoutingTarget(entry.service) || !isSelectable(entry.service) ? null : entry;
          const options = entry.options.filter((option) => !isRoutingTarget(option));
          return options.length ? { ...entry, options } : null;
        })
        .filter((entry): entry is PriceListEntry => entry !== null),
    }))
    .filter((group) => group.entries.length > 0), [categories]);
  const [selectedCategory, setSelectedCategory] = useDraftState<string>(`${DRAFT}:category`, () => browsable[0]?.category ?? 'Haircuts');
  const [isSubmitted, setIsSubmitted] = useDraftState(`${DRAFT}:submitted`, false);
  // How the salon reaches the customer about this booking (lib/phone.ts):
  // the account's saved number to start with, saved back when it changes.
  const [contactPhone, setContactPhone] = useDraftState<string>(`${DRAFT}:phone`, () => customerPhone ?? '');
  // The server found this exact request already made (a lost answer, a second
  // tap): nothing new was booked, so the success screen says where it is.
  const [alreadyRequested, setAlreadyRequested] = useDraftState(`${DRAFT}:alreadyRequested`, false);
  // A newer price the server returned instead of booking: the customer must
  // see it and confirm again. Keyed by service so a different choice drops it.
  const [repricedQuote, setRepricedQuote] = useDraftState<ClientQuote | null>(`${DRAFT}:reprice`, null);

  // The choices live in the URL too, so every sign-in route comes back to
  // them (wizard-url-state.ts, plan §5 A0); a bare /book in the same tab
  // restores them from sessionStorage.
  const selection: WizardSelection = {
    serviceId: selectedServiceId, originId: consultationOriginId, stylistId: selectedStylistId,
    date: selectedStylistId ? selectedDay : null, time: selectedTime, step,
  };
  useWizardUrlState(selection, {
    done: isSubmitted,
    parse: (query) => parseWizardQuery(query, queryRules),
    restore: (restored) => {
      setSelectedServiceId(restored.serviceId);
      setConsultationOriginId(restored.originId);
      setSelectedStylistId(restored.stylistId);
      if (restored.date) setSelectedDay(restored.date);
      setSelectedTime(restored.time);
      setStep(restored.step);
    },
  });
  // Where sign-in, a Google round trip or the emailed link bring the customer back to.
  const returnPath = `${localizeHref(locale, '/book')}?${new URLSearchParams(wizardQueryParams({ ...selection, step: 'CONFIRM' }))}`;
  const needsAccount = needsAccountStep(account);
  // A customer who just signed in or confirmed their email inside the wizard:
  // the account's saved phone fills the contact number left empty while signed out.
  useEffect(() => {
    if (customerPhone && !contactPhone.trim()) setContactPhone(customerPhone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerPhone]);

  const [bookingDays, setBookingDays] = useState<BookingDay[]>([]);
  // Separate from isLoading (the submit button): a reload after a refused
  // booking must not make the button show "Processing…" again.
  const [daysLoading, setDaysLoading] = useState(false);
  // Bumped after a booking attempt is refused so the fortnight is re-read.
  const [daysVersion, setDaysVersion] = useState(0);
  // True when the last slot lookup failed (vs a genuinely empty day) — lets us
  // show "couldn't load times" instead of implying the salon is fully booked.
  const [slotLoadFailed, setSlotLoadFailed] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  // The time being confirmed went (a refused booking re-read the fortnight and
  // it was no longer free): the customer is back on the times, so they say it,
  // where the confirm step's error can no longer be seen. `card`: the refused
  // request carried a card, so a hold may have been placed — and released.
  const [lostTime, setLostTime] = useState<{ day: string; time: string; card: boolean } | null>(null);
  const refusedWithCard = useRef(false);
  // Online booking closed while the wizard was open. The server answers every
  // lookup and request with "closed" from then on, so the wizard says what
  // /book says when closed, instead of "no appointments available".
  const [bookingClosed, setBookingClosed] = useState(false);
  const closedNotice = useRef<HTMLDivElement>(null);
  // The step the customer was using is gone: take them (and a screen reader)
  // to what replaced it.
  useEffect(() => {
    if (bookingClosed) closedNotice.current?.focus();
  }, [bookingClosed]);
  // Colour patch-test gate: populated when a colour service + date are selected
  const [colourGate, setColourGate] = useState<{ eligible: boolean; reason: string; testDate: string | null } | null>(null);

  // Card deposit (docs/superpowers/specs/2026-10-13-square-deposits-design.md).
  // The review step reads the deposit for the chosen service from the server
  // (again after a price change); submitBooking works it out once more and
  // refuses if it changed. No deposit due: the review step is exactly as before.
  const [quoteVersion, setQuoteVersion] = useState(0);
  const [depositAnswer, setDepositAnswer] = useState<{ serviceId: string; customerId: string | null; preview: BookingQuotePreview } | null>(null);
  const [depositCard, setDepositCard] = useState<DepositCard | null>(null);
  // The server could not take a card payment after all (PAYMENT_UNAVAILABLE).
  const [paymentRefused, setPaymentRefused] = useState(false);
  const [checkingCard, setCheckingCard] = useState(false);
  // The card authorization a retry must send again unchanged (deposit-submission.ts).
  const pendingDeposit = useRef<DepositSubmission | null>(null);
  // Set synchronously, so a second tap cannot start a second authorization
  // before the disabled button has rendered.
  const submitting = useRef(false);
  const [heldDeposit, setHeldDeposit] = useDraftState<number | null>(`${DRAFT}:held`, null);

  const stepHeading = useRef<HTMLHeadingElement>(null);
  const gateHeading = useRef<HTMLHeadingElement>(null);
  const previousPanel = useRef({ step, pendingGateId, isSubmitted });
  useEffect(() => {
    const previous = previousPanel.current;
    previousPanel.current = { step, pendingGateId, isSubmitted };
    if (previous.step === step && previous.pendingGateId === pendingGateId && previous.isSubmitted === isSubmitted) return;
    // A choice near the bottom of a long list must reveal the next panel.
    const heading = pendingGateId ? gateHeading.current : stepHeading.current;
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  }, [step, pendingGateId, isSubmitted]);

  const serviceById = useMemo(() => new Map(services.map((service) => [service.id, service])), [services]);
  const offeringById = useMemo(() => new Map(offerings.map((offering) => [offering.id, offering])), [offerings]);
  const selectedService = selectedServiceId ? serviceById.get(selectedServiceId) ?? null : null;
  const consultationOrigin = consultationOriginId ? serviceById.get(consultationOriginId) ?? null : null;
  const pendingGate = useMemo(() => {
    const service = pendingGateId ? serviceById.get(pendingGateId) : undefined;
    if (!service) return null;
    const routed = resolveConsultationTarget(service, services);
    return { service, fee: routed?.target.amountPence ?? 0, hasTarget: routed !== null };
  }, [pendingGateId, serviceById, services]);
  const selectedStylist = selectedStylistId === ANY_STYLIST_ID
    ? { id: ANY_STYLIST_ID, name: t('stylist.anyone'), role: t('stylist.firstAvailable') }
    : stylists.find((stylist) => stylist.id === selectedStylistId) ?? null;
  const activeQuote = repricedQuote && repricedQuote.serviceId === selectedService?.id ? repricedQuote : null;

  /**
   * "Full Head Colour & Blow Dry · Long hair" for an option; the service name
   * otherwise. A name with no translation in the page's language is shown in
   * English and marked lang="en", so a screen reader pronounces it as English;
   * the hair-length label is always the page's own language.
   */
  const displayName = (service: ClientService): ReactNode => {
    const offering = service.offeringId ? offeringById.get(service.offeringId) : undefined;
    if (!offering) return <span lang={service.translated ? undefined : 'en'}>{service.name}</span>;
    const name = <span lang={offering.translated ? undefined : 'en'}>{offering.name}</span>;
    const length = service.hairLength ? tp.dynamic(`hairLength.${service.hairLength}`) : null;
    return length ? <>{name} · {length}</> : name;
  };
  // A category without a translation shows its stored (English) name.
  const categoryLang = (category: string) => (locale === 'en-GB' || tp.has(`categories.${category}`) ? undefined : 'en');

  const dayString = selectedDay;
  const days = useMemo(() => Array.from({ length: BOOKING_DAYS_MAX }, (_, offset) => format(addDays(startOfToday(), offset), 'yyyy-MM-dd')), []);
  // The salon's (London) today: the only day whose times the online notice
  // period can grey out, so the only day that explains it.
  const [salonToday] = useState(() => salonDateKey(new Date()));

  // One request per stylist/service fills the whole date strip and every day's
  // times; changing the day is then instant and costs no extra database work.
  const accountState = account === undefined ? 'account' : account === null ? 'guest' : account.verified ? 'verified' : 'unverified';
  useEffect(() => {
    if (selectedStylist && selectedService) {
      let cancelled = false;
      const loadDays = async () => {
        setDaysLoading(true);
        setSlotLoadFailed(false);
        try {
          const result = await fetchBookingDays(selectedStylist.id, days, selectedService.duration);
          // Ignore a response that arrived after the inputs changed (out-of-order guard)
          if (cancelled) return;
          if (result.ok) {
            setBookingDays(result.days);
            // A chosen time that is no longer free (e.g. after a refused booking)
            // is dropped, and a customer on the confirm step goes back to the
            // times. The captured time/step are current: no time can be picked
            // while the times are loading, and every day click clears the time.
            const next = reconcileSelection(result.days, dayString, selectedTime, step);
            if (next.time !== selectedTime) {
              setSelectedTime(next.time);
              if (selectedTime) {
                setLostTime({ day: dayString, time: selectedTime, card: refusedWithCard.current });
                // Its refusal belonged to the confirm step; the times now say it.
                setBookingError(null);
              }
            }
            if (next.step !== step) setStep(next.step);
          } else if (isBookingClosedAnswer(result)) {
            setBookingClosed(true);
          } else {
            setBookingDays([]);
            setSlotLoadFailed(true);
          }
        } catch {
          if (cancelled) return;
          setBookingDays([]);
          setSlotLoadFailed(true);
        } finally {
          if (!cancelled) setDaysLoading(false);
        }
      };
      loadDays();
      return () => { cancelled = true; };
    }
    // selectedStylist is derived from its id each render; the id is the dependency.
    // The day is deliberately not one: every day arrives in the same response.
    // accountState: signing in or confirming the email inside the wizard reads
    // the fortnight again, live, so a time that went meanwhile is caught here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStylistId, selectedService, days, daysVersion, accountState]);

  const dayInfo = bookingDays.find((day) => day.date === dayString) ?? null;
  // The time a returning customer had chosen went: the nearest free ones instead (plan §5 A0 point 5).
  const nearestTimes = lostTime ? nearestFreeTimes(bookingDays, lostTime.day, lostTime.time) : [];
  const isUnavailable = (day: string) => bookingDays.find((entry) => entry.date === day)?.status === 'UNAVAILABLE';

  // Check colour patch-test eligibility whenever a colour service + date is selected
  // Signed out, there is no history to check: it is checked once they sign in.
  const signedOut = account === null;
  useEffect(() => {
    if (!selectedService || !selectedService.requiresPatchTest || signedOut) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resets gate when service changes; new rule from eslint-config-next 16.2.10, pre-existing pattern
      setColourGate(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const { checkColourEligibility } = await import('@/app/actions/booking');
      const res = await checkColourEligibility(selectedService.id, dayString);
      if (!cancelled) {
        setColourGate({ eligible: res.eligible, reason: res.reason, testDate: res.testDate });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedService, dayString, signedOut]);

  // Read whenever the review step opens, again after a price change
  // (quoteVersion), and again for a different account (customerId: signing in
  // here turns a guest's list price into the customer's tier price, and a close
  // customer pays no deposit). While a new answer loads, the last one for the
  // same service and account stays on screen, so Square's card field is not
  // torn down and retyped; if it was out of date the server says so
  // (QUOTE_CHANGED). Another account's answer is never shown.
  const quoteServiceId = step === 'CONFIRM' ? selectedServiceId : null;
  useEffect(() => {
    if (!quoteServiceId) return;
    let cancelled = false;
    previewBookingQuote(quoteServiceId).then(
      (preview) => { if (!cancelled) setDepositAnswer({ serviceId: quoteServiceId, customerId, preview }); },
      // Unknown is not "none": the server still says if a deposit is due (QUOTE_CHANGED).
      () => { if (!cancelled) setDepositAnswer({ serviceId: quoteServiceId, customerId, preview: { ok: false } }); },
    );
    return () => { cancelled = true; };
  }, [quoteServiceId, quoteVersion, customerId]);
  const depositPreview = depositAnswer && quoteServiceId && depositAnswer.serviceId === quoteServiceId && depositAnswer.customerId === customerId
    ? depositAnswer.preview : null;
  const depositDue = depositPreview?.ok && depositPreview.depositPence > 0 ? depositPreview : null;
  // A deposit can only be paid with Square configured for this site.
  const cardPayable = Boolean(depositDue && payment.square && !paymentRefused);
  // Less than DEPOSIT_REFUND_NOTICE_HOURS ahead: once confirmed, cancelling
  // keeps the deposit; less than ONLINE_CANCEL_NOTICE_HOURS, it can no longer
  // be cancelled online at all (cancelAppointment). The review step says so.
  const selectedStart = depositDue !== null && selectedTime !== null ? resolveSalonDateTime(dayString, selectedTime).utc : null;
  const startsWithin24Hours = selectedStart !== null && !meetsMinimumNotice(selectedStart, new Date(), ONLINE_CANCEL_NOTICE_HOURS * 60);
  const startsWithinRefundNotice = selectedStart !== null && !isDepositRefundableOnCancel(selectedStart, new Date());

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStylist || !selectedService || !selectedTime) return;
    // Block ineligible colour bookings client-side (server is still source of truth)
    if (colourGate && !colourGate.eligible) return;
    // One submission at a time: a second tap must never authorize the card twice.
    if (submitting.current) return;
    if (depositDue && !cardPayable) return;
    // Checked before the card is: a missing number never reaches Square.
    const phone = normalizeContactPhone(contactPhone);
    if (!phone) {
      setBookingError(t(contactPhone.trim() ? 'confirm.phoneInvalid' : 'confirm.phoneRequired'));
      return;
    }
    submitting.current = true;

    setIsLoading(true);
    setBookingError(null);
    // Which step a throw came from, for the card-step report below.
    let phase: 'card' | 'submit' = 'card';
    try {
      // A deposit is due: the card is tokenized for exactly the amount shown
      // (Square may ask the bank to verify it with the customer), under a new
      // attempt key — unless the last submission never got its answer, which
      // is sent again unchanged so it can only ever be authorized once.
      let submission: DepositSubmission | null = null;
      if (depositDue) {
        const fingerprint = submissionFingerprint({
          serviceId: selectedService.id, stylistId: selectedStylist.id, date: dayString, time: selectedTime, depositPence: depositDue.depositPence,
        });
        submission = reusableSubmission(pendingDeposit.current, fingerprint);
        if (!submission) {
          if (!depositCard) {
            if (payment.square) sendCardCheckFailure({ kind: 'CARD_NOT_READY' }, payment.square.environment);
            setBookingError(t('deposit.cardNotReady'));
            return;
          }
          setCheckingCard(true);
          // Bounded, so a stalled SDK cannot hold the button (and this
          // submission lock) for good: the time-out lands in the catch below.
          const token = await withTimeout(depositCard.tokenize(depositVerificationDetails(depositDue.depositPence, payment.payer)), SQUARE_TOKENIZE_TIMEOUT_MS);
          setCheckingCard(false);
          if (!token) {
            setBookingError(t('deposit.cardInvalid'));
            return;
          }
          submission = { attemptKey: crypto.randomUUID(), token, fingerprint, pendingAnswers: 0 };
        }
        pendingDeposit.current = submission;
      }

      phase = 'submit';
      const result = await submitBooking({
        stylistId: selectedStylist.id,
        serviceId: selectedService.id,
        // Send the salon-local calendar day the customer saw as a plain string so
        // the server (slot grid, conflict window and weekday) all share one day
        // frame — a browser-local Date would drift a day under BST.
        date: dayString,
        time: selectedTime,
        consultationForServiceId: consultationOrigin?.id,
        phone,
        // The exact price on screen. If the price list changed meanwhile the
        // server books nothing and returns the new price to confirm.
        // With the tier the server quoted (never chosen here): a tier staff
        // change meanwhile is answered like a new price.
        expectedQuote: activeQuote
          ? { serviceId: activeQuote.serviceId, priceVersion: activeQuote.priceVersion, amountPence: activeQuote.amountPence, tier: activeQuote.tier?.tier }
          : { serviceId: selectedService.id, priceVersion: selectedService.priceVersion, amountPence: selectedService.amountPence, tier: depositPreview?.ok ? depositPreview.tier : undefined },
        // The deposit on screen, when known; the server refuses if it changed.
        ...(depositPreview?.ok ? { expectedDepositPence: depositPreview.depositPence } : {}),
        ...(submission ? { paymentToken: submission.token, attemptKey: submission.attemptKey } : {}),
      });
      // Any settled answer settles the authorization: the next confirm
      // tokenizes afresh. So does one still unsettled after repeated tries.
      let stuck = false;
      if (submission) {
        const next = afterDepositAnswer(submission, result);
        pendingDeposit.current = next.keep;
        stuck = next.stuck;
      }

      if (result.success) {
        setIsSubmitted(true);
        setAlreadyRequested(result.alreadyRequested === true);
        setRepricedQuote(null);
        // Only a hold this request actually placed (a repeat of a request
        // already made places none).
        setHeldDeposit(result.depositHeldPence ?? null);
      } else if (isBookingClosedAnswer(result)) {
        // Closed between loading the times and confirming: the same answer as
        // a lookup refused for it.
        setBookingClosed(true);
      } else if (result.quote) {
        setRepricedQuote(result.quote);
        setBookingError(t('confirm.priceChanged'));
        // A new price can mean a new deposit: read it again.
        setQuoteVersion((version) => version + 1);
      } else if (result.code === 'QUOTE_CHANGED' && result.deposit) {
        // The deposit the customer must review now; confirming again
        // authorizes the card afresh for that amount.
        setDepositAnswer({ serviceId: selectedService.id, customerId, preview: { ok: true, ...result.deposit } });
        setBookingError(result.error);
      } else {
        setBookingError(stuck ? t('deposit.pendingGiveUp') : result.error || t('confirm.bookingFailed'));
        if (result.code === 'PAYMENT_UNAVAILABLE') setPaymentRefused(true);
        // The time may have just been taken: re-read the fortnight. An answer
        // about the card says nothing about the time.
        if (!result.code || !PAYMENT_ANSWER_CODES.has(result.code)) {
          refusedWithCard.current = submission !== null;
          setDaysVersion((version) => version + 1);
        }
      }
    } catch (error) {
      // A rejected action (dropped connection, DB error) — or a card check
      // that never answered — must not leave the button stuck on
      // "Processing…": surface a message and re-enable it. A card
      // authorization stays pending: retrying sends the same key and token,
      // so the server answers with what the first one did.
      setBookingError(t('confirm.genericError'));
      // Neither ever reaches the server's logs on its own. A card check that
      // threw was already reported from inside tokenize (square-web-payments).
      if (payment.square && depositDue) {
        if (phase === 'submit') sendCardCheckFailure(thrownReport('SUBMIT_FAILED', error), payment.square.environment);
        else if (error instanceof SquareTimeoutError) sendCardCheckFailure(thrownReport('TOKENIZE_TIMEOUT', error), payment.square.environment);
      }
    } finally {
      submitting.current = false;
      setCheckingCard(false);
      setIsLoading(false);
    }
  };

  const term = searchTerm.trim().toLowerCase();
  const visibleEntries = (browsable.find((group) => group.category === selectedCategory)?.entries ?? [])
    .filter((entry) => !term || (entry.kind === 'single'
      ? entry.service.searchText.includes(term)
      : entry.offering.searchText.includes(term) || entry.options.some((option) => option.searchText.includes(term))));

  // Called when a service option is chosen. Gated services open the consultation
  // gate instead of proceeding straight to stylist selection.
  const handleSelectService = (service: ClientService) => {
    setRepricedQuote(null);
    if (service.requiresConsultation) {
      setPendingGateId(service.id);
      return;
    }
    if (!service.isBookable) return;
    setPendingGateId(null);
    setConsultationOriginId(null);
    setSelectedServiceId(service.id);
    setSelectedTime(null);
    setStep('STYLIST');
  };

  // Confirm the gate: swap to the consultation target and continue the flow.
  const confirmConsultation = () => {
    if (!pendingGate) return;
    const routed = resolveConsultationTarget(pendingGate.service, services);
    if (!routed) return;
    setConsultationOriginId(pendingGate.service.id);
    setSelectedServiceId(routed.target.id);
    setSelectedTime(null);
    setPendingGateId(null);
    setStep('STYLIST');
  };

  const renderStepIndicator = () => (
    <div className="flex gap-1.5 mb-5 sm:mb-8" aria-hidden="true">
      {STEPS.map((s, idx) => (
        <div
          key={s}
          className={`h-1 flex-1 rounded-full ${
            STEPS.indexOf(step) >= idx || isSubmitted
              ? 'bg-zinc-900'
              : 'bg-gray-200'
          }`}
        />
      ))}
    </div>
  );

  const dayLabel = (day: string, options: Intl.DateTimeFormatOptions) => formatCalendarDay(locale, day, options);

  const priceSource = activeQuote ?? (selectedService ? {
    amountPence: selectedService.amountPence,
    priceType: selectedService.priceType,
    vatDisplay: selectedService.vatDisplay,
    priceNature: selectedService.priceNature,
  } : null);

  if (isSubmitted) {
    return (
      <div className="max-w-xl mx-auto text-center py-8 sm:py-12">
        <div className="w-14 h-14 bg-zinc-100 text-zinc-900 rounded-full flex items-center justify-center mx-auto mb-6">
          <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <h2 ref={stepHeading} tabIndex={-1} className="scroll-mt-24 text-2xl sm:text-3xl font-serif mb-4 text-zinc-900 focus:outline-none">{t('done.title')}</h2>
        <p className={`text-zinc-700 ${alreadyRequested || heldDeposit ? 'mb-3' : 'mb-8'}`}>
          {t('done.body', { hours: replyHours })}
        </p>
        {alreadyRequested && (
          <p className={`text-zinc-700 ${heldDeposit ? 'mb-3' : 'mb-8'}`}>
            {t('done.alreadyRequested')}
          </p>
        )}
        {heldDeposit ? (
          <p className="text-zinc-700 mb-8 max-w-xl mx-auto">{t('done.depositHeld', { amount: formatPrice(heldDeposit) })}</p>
        ) : null}
        <Link
          href="/appointments"
          onClick={() => {
            // The request is made; a later visit to /book starts fresh.
            for (const key of ['step', 'service', 'stylist', 'day', 'time', 'origin', 'gate', 'offering', 'option', 'search', 'category', 'submitted', 'alreadyRequested', 'reprice', 'held']) clearDraft(`${DRAFT}:${key}`);
          }}
          className="inline-flex min-h-11 items-center justify-center bg-zinc-900 text-white px-5 py-2.5 font-semibold text-sm hover:bg-black rounded-md transition-colors"
        >
          {t('done.viewBookings')}
        </Link>
      </div>
    );
  }

  if (bookingClosed) {
    return (
      <div
        ref={closedNotice}
        tabIndex={-1}
        className="max-w-4xl mx-auto bg-white shadow-xl px-4 py-10 sm:p-12 rounded-xl border border-zinc-100 text-center focus:outline-none"
      >
        <div className="max-w-xl mx-auto">
          <BookingClosedNotice t={t} {...closedContact} heading="h2" />
        </div>
      </div>
    );
  }

  const renderOfferingEntry = (offering: ClientOffering, options: ClientService[]) => {
    const isOpen = openOfferingId === offering.id;
    const standard = options.filter((option) => option.priceType !== 'NHS').map((option) => option.amountPence);
    const needsConsultation = options.some((option) => option.requiresConsultation);
    const chosen = pendingOptionId ? options.find((option) => option.id === pendingOptionId) : undefined;
    return (
      <div key={offering.id} className={`border rounded-lg transition-colors ${isOpen ? 'border-zinc-900' : 'border-zinc-200 hover:border-zinc-400'}`}>
        <button
          type="button"
          onClick={() => { setOpenOfferingId(isOpen ? null : offering.id); setPendingOptionId(null); }}
          aria-expanded={isOpen}
          className="w-full p-3 sm:p-6 flex justify-between gap-3 items-start sm:items-center text-left hover:bg-zinc-50 rounded-lg"
        >
          <div className="min-w-0 flex-1">
            <h3 className="font-medium text-zinc-900 text-base sm:text-lg" lang={offering.translated ? undefined : 'en'}>{offering.name}</h3>
            {needsConsultation && (
              <span className="inline-block mt-1 text-[11px] uppercase tracking-wider font-semibold text-zinc-700 bg-zinc-100 border border-zinc-300 rounded px-2 py-0.5">
                {t('service.consultationRequired')}
              </span>
            )}
            {offering.description && (
              <p className="text-sm text-zinc-500 mt-1 hidden sm:block" lang={offering.translated ? undefined : 'en'}>{offering.description}</p>
            )}
          </div>
          {standard.length > 0 && (
            <span className="shrink-0 font-serif text-base sm:text-lg text-zinc-900 font-medium whitespace-nowrap">
              {needsConsultation
                ? tp('fromPrice', { price: formatPrice(Math.min(...standard)) })
                : Math.min(...standard) === Math.max(...standard)
                ? formatPrice(standard[0])
                : tp('range', { min: formatPrice(Math.min(...standard)), max: formatPrice(Math.max(...standard)) })}
            </span>
          )}
        </button>
        {isOpen && (
          <fieldset className="border-t border-zinc-200 p-3 sm:p-6">
            <legend className="sr-only">{t('service.chooseOption')}</legend>
            <p className="text-sm font-medium text-zinc-700 mb-3" aria-hidden="true">{t('service.chooseOption')}</p>
            {options.some((option) => option.hairLength) && <HairLengthChart />}
            <div className="grid gap-2">
              {options.map((option) => {
                const selectable = isSelectable(option);
                const base = option.surchargeBaseServiceId ? serviceById.get(option.surchargeBaseServiceId) : undefined;
                return (
                  <label
                    key={option.id}
                    className={`flex flex-wrap items-start justify-between gap-2 sm:gap-4 rounded-lg border p-3 ${selectable ? 'cursor-pointer hover:border-zinc-400' : 'opacity-60'} ${pendingOptionId === option.id ? 'border-zinc-900 bg-zinc-50' : 'border-zinc-200'}`}
                  >
                    <span className="flex items-start gap-3">
                      <input
                        type="radio"
                        name={`option-${offering.id}`}
                        value={option.id}
                        checked={pendingOptionId === option.id}
                        disabled={!selectable}
                        onChange={() => setPendingOptionId(option.id)}
                        className="mt-1 accent-zinc-900"
                      />
                      <span>
                        <span className="block text-sm font-medium text-zinc-900">
                          {option.hairLength ? <OptionLabel option={option} /> : tp.dynamic(`priceType.${option.priceType}`)}
                          {option.hairLength && option.priceType === 'NHS' && <> · {tp('columns.nhs')}</>}
                        </span>
                        <span className="block text-xs text-zinc-500"><Duration option={option} /></span>
                        {!selectable && <span className="block text-xs text-zinc-600 mt-1">{t('service.notBookable')}</span>}
                      </span>
                    </span>
                    <span className="min-w-0 max-w-full text-right">
                      <span className="block font-serif text-base text-zinc-900 tabular-nums">{formatServicePrice(option)}</span>
                      <PriceFinePrint service={option} showNhs />
                      <SurchargeBreakdown option={option} base={base} />
                    </span>
                  </label>
                );
              })}
            </div>
            {options.some(requiresEligibilityProof) && <p className="mt-3 text-xs text-zinc-500">{tp('eligibilityProof')}</p>}
            <button
              type="button"
              disabled={!chosen || !isSelectable(chosen)}
              onClick={() => chosen && handleSelectService(chosen)}
              className="mt-4 min-h-11 w-full sm:w-auto bg-zinc-900 text-white px-5 py-2.5 rounded-lg text-sm font-semibold hover:bg-black disabled:opacity-50 transition-colors"
            >
              {t('service.select')}
            </button>
          </fieldset>
        )}
      </div>
    );
  };

  const renderSingleEntry = (service: ClientService) => (
    <button
      type="button"
      key={service.id}
      onClick={() => handleSelectService(service)}
      className="w-full text-left border border-zinc-200 p-3 sm:p-6 rounded-lg flex flex-wrap justify-between gap-3 items-start sm:items-center hover:border-zinc-400 hover:bg-zinc-50 cursor-pointer transition-colors group"
    >
      <div className="min-w-0 flex-1">
        <h3 className="font-medium text-zinc-900 group-hover:text-zinc-900 transition-colors text-base sm:text-lg" lang={service.translated ? undefined : 'en'}>{service.name}</h3>
        {service.requiresConsultation && (
          <span className="inline-block mt-1 text-[11px] uppercase tracking-wider font-semibold text-zinc-700 bg-zinc-100 border border-zinc-300 rounded px-2 py-0.5">
            {t('service.consultationRequired')}
          </span>
        )}
        <div className="flex items-center gap-3 mt-1">
          <span className="text-sm text-zinc-600 flex items-center gap-1">
            <svg className="w-4 h-4 text-zinc-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <Duration option={service} />
          </span>
          {service.description && (
            <span className="text-sm text-zinc-500 hidden sm:inline-block border-l border-zinc-300 pl-3" lang={service.translated ? undefined : 'en'}>
              {service.description}
            </span>
          )}
        </div>
      </div>
      <span className="shrink-0 text-right">
        <span className="block font-serif text-lg sm:text-xl text-zinc-900 font-medium whitespace-nowrap">{formatServicePrice(service)}</span>
      </span>
      <PriceFinePrint service={service} showNhs className="w-full text-left" />
    </button>
  );

  return (
    <div className="max-w-4xl mx-auto min-w-0 bg-white shadow-sm p-3 sm:p-6 md:p-8 md:min-h-[600px] rounded-xl border border-zinc-200 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-offset-2 [&_button:focus-visible]:outline-zinc-900">
      {renderStepIndicator()}

      <div className="mb-5 sm:mb-8">
        <h2 ref={stepHeading} tabIndex={-1} className="scroll-mt-24 text-2xl font-serif mb-1 sm:mb-2 text-zinc-900 focus:outline-none">{t.dynamic(`steps.${step}`)}</h2>
        <p className="text-zinc-600 text-sm">
          {t('steps.progress', { current: STEPS.indexOf(step) + 1, total: STEPS.length })}
        </p>
      </div>

      {step === 'SERVICE' && (
        <div className="space-y-4 sm:space-y-6">
          {pendingGate && (
            <div className="rounded-lg border border-zinc-300 bg-zinc-50 p-4 sm:p-6">
              <h3 ref={gateHeading} tabIndex={-1} className="scroll-mt-24 font-serif text-lg text-zinc-900 mb-2 focus:outline-none">{displayName(pendingGate.service)}</h3>
              {pendingGate.hasTarget ? (
                <>
                  <p className="text-sm text-zinc-700">
                    {pendingGate.fee > 0
                      ? t('gate.byConsultation', { fee: formatPrice(pendingGate.fee), months: CONSULTATION_CREDIT_MONTHS })
                      : t('gate.byConsultationFree', { fee: t('gate.freeFee') })}
                  </p>
                  <div className="mt-4 flex flex-wrap items-center gap-2 sm:gap-3">
                    <button
                      type="button"
                      onClick={confirmConsultation}
                      className="min-h-11 bg-zinc-900 text-white px-4 py-2.5 rounded-lg text-sm font-semibold hover:bg-black transition-colors"
                    >
                      {t('gate.bookConsultation')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingGateId(null)}
                      className="min-h-11 text-sm font-medium text-zinc-600 hover:text-zinc-900 px-3"
                    >
                      {t('gate.back')}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm text-zinc-700">
                    {t('gate.consultationOnly')}
                  </p>
                  <button
                    type="button"
                    onClick={() => setPendingGateId(null)}
                    className="mt-4 min-h-11 text-sm font-medium text-zinc-600 hover:text-zinc-900"
                  >
                    {t('gate.backToServices')}
                  </button>
                </>
              )}
            </div>
          )}
          <div className="flex flex-col sm:flex-row gap-3 sm:gap-4">
             {/* Category Dropdown */}
             <div className="sm:w-1/3">
                <label htmlFor="booking-category" className="block text-sm font-medium text-zinc-700 mb-2">{t('service.category')}</label>
                <div className="relative">
                   <select
                      id="booking-category"
                      value={selectedCategory}
                      onChange={(e) => setSelectedCategory(e.target.value)}
                      className="block w-full pl-4 pr-10 py-3 border border-zinc-300 rounded-lg leading-5 bg-white focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:border-zinc-900 transition-all appearance-none text-zinc-900"
                   >
                      {browsable.map(({ category }) => (
                         <option key={category} value={category} lang={categoryLang(category)}>{categoryLabel(category)}</option>
                      ))}
                   </select>
                   <div className="absolute inset-y-0 right-0 flex items-center px-2 pointer-events-none">
                      <svg className="h-4 w-4 text-zinc-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                         <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                   </div>
                </div>
             </div>

             {/* Search Bar */}
             <div className="sm:w-2/3">
                <label htmlFor="booking-search" className="block text-sm font-medium text-zinc-700 mb-2">{t('service.search')}</label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                    <svg className="h-5 w-5 text-zinc-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                    </svg>
                  </div>
                  <input
                    id="booking-search"
                    type="search"
                    className="block w-full pl-10 pr-3 py-3 border border-zinc-300 rounded-lg leading-5 bg-white placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:border-zinc-900 transition-all text-zinc-900"
                    placeholder={t('service.searchPlaceholder', { category: categoryLabel(selectedCategory) })}
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                  />
                </div>
             </div>
          </div>

          <div className="space-y-3 mt-4 sm:mt-6">
             <h3 className="font-medium text-zinc-500 text-sm uppercase tracking-wider mb-3">{t('service.available')}</h3>
            {visibleEntries.length > 0 ? (
              <div className="grid gap-2 sm:gap-4">
                {visibleEntries.map((entry) => entry.kind === 'offering'
                  ? renderOfferingEntry(entry.offering, entry.options)
                  : renderSingleEntry(entry.service))}
              </div>
            ) : (
              <div className="text-center py-12 text-zinc-500 bg-zinc-50 rounded-lg border border-zinc-100 border-dashed">
                <p>{t('service.noResults', { category: categoryLabel(selectedCategory), term: searchTerm })}</p>
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="mt-2 min-h-11 text-zinc-700 underline text-sm hover:text-zinc-900"
                >
                  {t('service.clearSearch')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {step === 'STYLIST' && (
        <div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 sm:gap-6 mb-5 sm:mb-8">
            <button
              type="button"
              onClick={() => { setSelectedStylistId(ANY_STYLIST_ID); setSelectedTime(null); setStep('DATE'); }}
              className="border border-dashed border-zinc-300 p-3 sm:p-6 rounded-lg flex items-center gap-3 text-left sm:block sm:text-center hover:border-zinc-400 hover:bg-zinc-50 cursor-pointer transition-all shadow-sm group"
            >
              <div className="shrink-0 w-12 h-12 sm:w-24 sm:h-24 bg-zinc-100 rounded-full sm:mx-auto sm:mb-4 flex items-center justify-center ring-2 ring-offset-2 ring-transparent group-hover:ring-zinc-900 transition-all">
                <svg className="w-7 h-7 sm:w-10 sm:h-10 text-zinc-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M17 20h5v-2a4 4 0 00-3-3.87M9 20H4v-2a4 4 0 013-3.87m6-1.13a4 4 0 10-4-4 4 4 0 004 4zm6 0a3 3 0 10-3-3" />
                </svg>
              </div>
              <div className="min-w-0">
                <h3 className="font-medium text-zinc-900 text-base sm:text-lg">{t('stylist.anyone')}</h3>
                <p className="text-sm text-zinc-600 mt-1">{t('stylist.firstAvailable')}</p>
              </div>
            </button>
            {stylists.map(stylist => (
              <button
                type="button"
                key={stylist.id}
                onClick={() => { setSelectedStylistId(stylist.id); setSelectedTime(null); setStep('DATE'); }}
                className="border border-zinc-200 p-3 sm:p-6 rounded-lg flex items-center gap-3 text-left sm:block sm:text-center hover:border-zinc-400 hover:bg-zinc-50 cursor-pointer transition-all shadow-sm group"
              >
                 <div className="shrink-0 w-12 h-12 sm:w-24 sm:h-24 bg-zinc-200 rounded-full sm:mx-auto sm:mb-4 overflow-hidden ring-2 ring-offset-2 ring-transparent group-hover:ring-zinc-900 transition-all">
                   {stylist.imageUrl ? (
                     // eslint-disable-next-line @next/next/no-img-element
                     <img src={stylist.imageUrl} alt={stylist.name} className="w-full h-full object-cover" />
                   ) : (
                     <div className="w-full h-full flex items-center justify-center text-2xl font-serif text-zinc-400 bg-zinc-100" aria-hidden="true">
                       {stylist.name.charAt(0)}
                     </div>
                   )}
                 </div>
                <div className="min-w-0">
                  <h3 className="font-medium text-zinc-900 text-base sm:text-lg">{stylist.name}</h3>
                  <p className="text-sm text-zinc-600 mt-1" lang={stylist.translated ? undefined : 'en'}>{stylist.role}</p>
                </div>
              </button>
            ))}
          </div>
          <button type="button" onClick={() => { setPendingGateId(null); setConsultationOriginId(null); setStep('SERVICE'); }} className="min-h-11 text-sm font-medium text-zinc-600 hover:text-zinc-900 flex items-center gap-1">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            {t('stylist.backToServices')}
          </button>
        </div>
      )}

      {step === 'DATE' && (
        <div className="animate-in slide-in-from-right-4 duration-300">
          {lostTime && !selectedTime && (
            <div className="mb-6 rounded-lg border border-zinc-300 bg-zinc-50 p-4 text-sm text-zinc-700" role="alert">
              <p className="font-medium text-zinc-900">
                {t('date.timeTaken', { time: lostTime.time, date: dayLabel(lostTime.day, { weekday: 'long', day: 'numeric', month: 'long' }) })}
              </p>
              {lostTime.card && <p className="mt-1">{t('date.timeTakenCard')}</p>}
              <NearestTimes
                options={nearestTimes}
                dayLabel={(day) => dayLabel(day, { weekday: 'short', day: 'numeric', month: 'short' })}
                onChoose={(choice) => { setLostTime(null); setSelectedDay(choice.date); setSelectedTime(choice.time); setStep('CONFIRM'); }}
              />
            </div>
          )}
          <div className="flex min-w-0 flex-col lg:flex-row gap-5 sm:gap-8 mb-5 sm:mb-8">
            {/* Date Selection - Sticky Sidebar on Desktop */}
            <div className="min-w-0 lg:w-1/3">
              <h3 className="font-medium mb-4 text-zinc-900 flex items-center gap-2">
                <svg className="w-5 h-5 text-zinc-900" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
                {t('date.selectDate')}
              </h3>
              <div className="bg-zinc-50 p-2 sm:p-4 rounded-xl border border-zinc-200">
                <div className="flex lg:flex-col space-x-2 lg:space-x-0 lg:space-y-3 overflow-x-auto lg:overflow-visible snap-x snap-mandatory lg:snap-none pb-2 lg:pb-0 scrollbar-thin scrollbar-thumb-zinc-300 scrollbar-track-transparent">
                  {days.map((day) => (
                    <DayChip
                      key={day}
                      weekday={dayLabel(day, { weekday: 'short' })}
                      dayOfMonth={Number(day.slice(8, 10))}
                      month={dayLabel(day, { month: 'short' })}
                      fullLabel={dayLabel(day, { weekday: 'long', day: 'numeric', month: 'long' })}
                      selected={day === selectedDay}
                      unavailable={!daysLoading && isUnavailable(day)}
                      onSelect={() => { setSelectedDay(day); setSelectedTime(null); }}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* Time Selection - Main Area */}
            <div className="min-w-0 lg:w-2/3">
              <h3 className="font-medium mb-4 text-zinc-900 flex items-center gap-2">
                <svg className="w-5 h-5 text-zinc-900" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                {t('date.availableTimes')}
              </h3>

              {daysLoading ? (
                <div className="flex flex-col items-center justify-center h-40 sm:h-64 text-zinc-500 text-sm bg-zinc-50 rounded-xl border border-zinc-100" role="status">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-zinc-900 mb-3" aria-hidden="true"></div>
                  {t('date.checking')}
                </div>
              ) : dayInfo?.status === 'OPEN' ? (
                <TimeSlotGrid slots={dayInfo.slots} selectedTime={selectedTime} onSelect={(time) => { setLostTime(null); setSelectedTime(time); }} />
              ) : dayInfo?.status === 'UNAVAILABLE' && !slotLoadFailed ? (
                <UnavailableDayBlock hours={dayInfo.hours} stylistName={selectedStylistId === ANY_STYLIST_ID ? null : selectedStylist?.name ?? null} />
              ) : (
                <div className="flex flex-col items-center justify-center h-40 sm:h-64 text-zinc-600 bg-zinc-50 rounded-xl border border-zinc-200 border-dashed text-center p-6">
                  <svg className="w-12 h-12 text-zinc-300 mb-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  <p className="font-medium">{slotLoadFailed ? t('date.loadFailed') : t('date.noneAvailable')}</p>
                  <p className="text-sm text-zinc-500 mt-1">{slotLoadFailed ? t('date.loadFailedHelp') : t('date.noneAvailableHelp')}</p>
                  {slotLoadFailed && (
                    <button type="button" onClick={() => setDaysVersion((version) => version + 1)} className="mt-3 min-h-11 rounded-md border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-50">
                      {t('date.tryAgain')}
                    </button>
                  )}
                </div>
              )}
              {dayString === salonToday && !daysLoading && !slotLoadFailed && (
                <p className="mt-4 text-xs text-zinc-500">{t('date.noticeHint', { count: MIN_BOOKING_NOTICE_MINUTES / 60 })}</p>
              )}
            </div>
          </div>

          <div className="flex justify-between gap-3 items-center pt-3 sm:pt-6 border-t border-zinc-100 sticky bottom-0 bg-white pb-[max(0.5rem,env(safe-area-inset-bottom))] z-10">
             <button type="button" onClick={() => setStep('STYLIST')} className="min-h-11 text-sm font-medium text-zinc-600 hover:text-zinc-900 flex items-center gap-1 px-3 py-2 rounded-md hover:bg-zinc-50 transition-colors">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
                {tc('actions.back')}
             </button>
             <div className="flex flex-col items-end">
               {selectedTime && (
                 <span className="text-xs text-zinc-600 mb-1 text-right">
                   {t('date.selectedAt', { date: dayLabel(selectedDay, { day: 'numeric', month: 'short' }), time: selectedTime })}
                 </span>
               )}
               <button
                 type="button"
                 disabled={!selectedTime}
                 onClick={() => setStep('CONFIRM')}
                 className="min-h-11 bg-zinc-900 text-white px-5 py-2.5 rounded-lg text-sm font-semibold hover:bg-black disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
               >
                 {tc('actions.continue')}
               </button>
             </div>
          </div>
        </div>
      )}

      {step === 'CONFIRM' && selectedService && (
        <form onSubmit={handleSubmit} className="space-y-5 sm:space-y-8">
          <div className="bg-zinc-50/50 p-4 sm:p-6 rounded-xl border border-zinc-200 shadow-sm">
            <h3 className="font-serif text-lg mb-4 pb-2 border-b border-zinc-200 text-zinc-900">{t('confirm.summary')}</h3>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6 text-sm">
              <div>
                <dt className="text-zinc-500 uppercase text-xs tracking-wider font-semibold block mb-1">{t('confirm.service')}</dt>
                <dd className="text-zinc-900 font-medium text-base">{displayName(selectedService)}</dd>
              </div>
              {consultationOrigin && (
                <div className="sm:col-span-2">
                  <dt className="text-zinc-500 uppercase text-xs tracking-wider font-semibold block mb-1">{t('confirm.consultationFor')}</dt>
                  <dd className="text-zinc-900 font-medium text-base">{displayName(consultationOrigin)}</dd>
                </div>
              )}
              <div>
                <dt className="text-zinc-500 uppercase text-xs tracking-wider font-semibold block mb-1">{t('confirm.stylist')}</dt>
                <dd className="text-zinc-900 font-medium text-base">{selectedStylist?.name}</dd>
              </div>
              <div>
                <dt className="text-zinc-500 uppercase text-xs tracking-wider font-semibold block mb-1">{t('confirm.date')}</dt>
                <dd className="text-zinc-900 font-medium text-base">{dayLabel(selectedDay, { day: 'numeric', month: 'long', year: 'numeric' })}</dd>
              </div>
              <div>
                <dt className="text-zinc-500 uppercase text-xs tracking-wider font-semibold block mb-1">{t('confirm.time')}</dt>
                <dd className="text-zinc-900 font-medium text-base">{selectedTime}</dd>
              </div>
              {priceSource && (
                <div className="sm:col-span-2 border-t border-zinc-200 pt-4 mt-2">
                  <div className="flex justify-between items-start gap-4">
                    <dt className="text-zinc-600 font-medium">{t('confirm.totalPrice')}</dt>
                    <dd className="min-w-0 max-w-full text-right">
                      <span className="block text-xl font-bold text-zinc-900 tabular-nums">{formatPrice(priceSource.amountPence)}</span>
                      {priceSource.priceType === 'NHS' && (
                        <span className="inline-block mt-1 text-xs bg-zinc-100 text-zinc-800 px-2 py-1 rounded-md font-medium border border-zinc-200">
                          {tp('nhsApplied')}
                        </span>
                      )}
                      {requiresEligibilityProof(priceSource) && <span className="block mt-2 text-xs text-zinc-500">{tp('eligibilityProof')}</span>}
                      <PriceFinePrint service={priceSource} className="mt-1" />
                    </dd>
                  </div>
                  {depositPreview?.ok && <TierPriceRows t={tt} formatPrice={formatPrice} preview={depositPreview} priceType={priceSource.priceType} />}
                  {depositDue && (
                    <DepositRows t={t} formatPrice={formatPrice} depositPence={depositDue.depositPence} remainderPence={depositDue.remainderPence} price={priceSource} />
                  )}
                </div>
              )}
            </dl>
          </div>

          {/* Signed out, or the email not yet confirmed: the account panel below the form asks for that first. */}
          {!needsAccount && (<>
          <div>
            <label htmlFor="booking-phone" className="block text-sm font-medium text-zinc-900 mb-2">{t('confirm.phoneLabel')}</label>
            <input
              id="booking-phone"
              name="phone"
              type="tel"
              autoComplete="tel"
              inputMode="tel"
              required
              maxLength={CONTACT_PHONE_MAX_LENGTH}
              value={contactPhone}
              onChange={(event) => setContactPhone(event.target.value)}
              aria-describedby="booking-phone-help"
              placeholder={t('confirm.phonePlaceholder')}
              className="block w-full rounded-md border-0 py-3 px-4 text-zinc-900 shadow-sm ring-1 ring-inset ring-zinc-300 placeholder:text-zinc-400 focus:ring-2 focus:ring-inset focus:ring-black sm:text-sm"
            />
            <p id="booking-phone-help" className="mt-2 text-xs text-zinc-500">{t('confirm.phoneHelp')}</p>
          </div>

          {depositPreview?.ok && depositPreview.tier === 'CLOSE' && <TierNoDepositNotice t={tt} />}
          {depositDue && (
            <div className="space-y-4">
              <DepositTerms t={t} amount={formatPrice(depositDue.depositPence)} startsWithin24Hours={startsWithin24Hours} startsWithinRefundNotice={startsWithinRefundNotice} replyHours={replyHours} />
              {cardPayable && payment.square ? (
                <DepositCardForm square={payment.square} phone={closedContact.phone} onCardChange={setDepositCard} />
              ) : (
                <PaymentUnavailableNotice t={t} phone={closedContact.phone} />
              )}
            </div>
          )}

          {colourGate && !colourGate.eligible && (
            <div className="rounded-lg border border-zinc-300 bg-zinc-50 p-4 text-sm text-zinc-700">
              <p className="font-medium">{t('confirm.patchTestTitle')}</p>
              <p className="mt-1">
                {colourGate.reason === 'expired' ? t('confirm.patchTestExpired') : t('confirm.patchTestBody')}
              </p>
              <button
                type="button"
                onClick={() => {
                  const test = services.find((s) => s.isPatchTest);
                  if (test) {
                    setSelectedServiceId(test.id);
                    setSelectedTime(null);
                    setStep('DATE');
                  }
                }}
                className="mt-3 min-h-11 rounded bg-zinc-900 px-3 py-2.5 text-white hover:bg-black"
              >
                {t('confirm.bookPatchTestFirst')}
              </button>
            </div>
          )}

          {bookingError && (
            <div className="p-4 rounded-lg bg-red-50 text-red-700 text-sm border border-red-200" role="alert">
              {bookingError}
            </div>
          )}

          <div className="flex flex-wrap justify-between gap-3 items-center pt-4 sm:pt-6 border-t border-zinc-100">
             <button type="button" onClick={() => setStep('DATE')} className="min-h-11 text-sm font-medium text-zinc-600 hover:text-zinc-900 flex items-center gap-1">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
                {tc('actions.back')}
             </button>
             <button
               type="submit"
               disabled={isLoading || !selectedTime || (colourGate !== null && !colourGate.eligible) || (depositDue !== null && (!cardPayable || !depositCard))}
               aria-busy={isLoading}
               className="min-h-11 w-full sm:w-auto bg-zinc-900 text-white px-4 sm:px-6 py-3 rounded-lg text-sm font-semibold hover:bg-black disabled:opacity-70 disabled:cursor-not-allowed transition-colors"
             >
               {isLoading ? (
                 <span className="flex items-center gap-2">
                   <span className="w-4 h-4 border-2 border-white/20 border-t-white rounded-full animate-spin" aria-hidden="true"></span>
                   {checkingCard ? t('deposit.verifying') : t('confirm.processing')}
                 </span>
               ) : depositDue
                 // The order button states the obligation to pay — at a new price too.
                 ? t(activeQuote ? 'deposit.submitNewPrice' : 'deposit.submit', { amount: formatPrice(depositDue.depositPence) })
                 : activeQuote ? t('confirm.confirmNewPrice') : t('confirm.confirmBooking')}
             </button>
          </div>
          </>)}
        </form>
      )}

      {/* Outside the request form: the panel holds forms of its own (plan §5 A0). */}
      {step === 'CONFIRM' && selectedService && needsAccount && (
        <div className="mt-5 sm:mt-8 space-y-4">
          <BookingAccountGate account={account ?? null} returnPath={returnPath} />
          <button type="button" onClick={() => setStep('DATE')} className="min-h-11 text-sm font-medium text-zinc-600 hover:text-zinc-900 flex items-center gap-1">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            {tc('actions.back')}
          </button>
        </div>
      )}
    </div>
  );
}

