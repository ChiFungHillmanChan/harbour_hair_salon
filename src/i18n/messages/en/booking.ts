import type { MessageTree } from '../../format';

const booking = {
  meta: {
    title: 'Book Your Hair Appointment in Leeds',
    description: 'Book your next hair appointment online at Harbour Hair Salon, Leeds city centre. Choose your service, stylist and time.',
    ogTitle: 'Book Your Appointment | Harbour Hair Salon Leeds',
    ogDescription: 'Book your next hair appointment online. Choose your service, stylist and time.',
  },
  closed: {
    titleWithPartners: 'Book your appointment',
    titlePhoneOnly: 'Book by phone',
    bodyWithPartners: 'Call the salon and we will find you a time, or book online through the sites below.',
    bodyPhoneOnly: 'Give us a ring and we will find you a time — it only takes a minute, and you will speak to the salon directly.',
    call: 'Call {phone}',
    bookOn: 'Book on {name}',
    phoneHours: 'We answer the phone during salon hours.',
    alreadyBooked: 'Already booked with us? View or cancel your appointment in <link>My Appointments</link>.',
  },
  hero: {
    titleStart: 'Book Your',
    titleEnd: 'Appointment',
    subtitle: 'Select your service, stylist, and preferred time.',
    heroAlt: 'Book your appointment at Harbour Hair Salon Leeds',
    verifiedReviews: { one: '{count} verified review', other: '{count} verified reviews' },
  },
  steps: {
    SERVICE: 'Select a Service',
    STYLIST: 'Choose a Stylist',
    DATE: 'Select Date & Time',
    CONFIRM: 'Review & Confirm',
    progress: 'Step {current} of {total}',
  },
  service: {
    category: 'Category',
    search: 'Search',
    searchPlaceholder: 'Search in {category}…',
    available: 'Available Services',
    consultationRequired: 'Consultation required',
    noResults: 'No services found in {category} matching "{term}"',
    clearSearch: 'Clear search',
    chooseOption: 'Choose your hair length and price',
    lengthLabel: 'Hair length',
    priceTypeLabel: 'Price',
    select: 'Select',
    selectOption: 'Select {option}',
    notBookable: 'This option cannot be booked online yet — please call the salon.',
  },
  gate: {
    /** {fee}: the consultation's price; {months}: CONSULTATION_CREDIT_MONTHS. The fee is credited against the treatment. */
    byConsultation: 'This service needs a {fee} consultation first. If you go ahead with the treatment within {months} months, the {fee} is taken off its price.',
    /** A consultation with no fee (nothing to credit): {fee} reads "free". */
    byConsultationFree: 'This service is by consultation. We\'ll book you a {fee} consultation to discuss it, then arrange the service with you.',
    freeFee: 'free',
    consultationOnly: 'This service is by consultation only. Please contact the salon to arrange it.',
    bookConsultation: 'Book a Consultation',
    back: 'Back',
    backToServices: 'Back to services',
  },
  stylist: {
    anyone: 'Anyone',
    firstAvailable: 'First available',
    backToServices: 'Back to Services',
  },
  date: {
    selectDate: 'Select Date',
    availableTimes: 'Available Times',
    checking: 'Checking availability…',
    morning: 'Morning',
    afternoon: 'Afternoon',
    evening: 'Evening',
    loadFailed: "We couldn't load available times",
    loadFailedHelp: 'Please try again in a moment, or call the salon to book.',
    tryAgain: 'Try again',
    noneAvailable: 'No appointments available',
    noneAvailableHelp: 'Please try selecting a different date or stylist.',
    selectedAt: '{date} at {time}',
    unavailable: 'Unavailable',
    dayUnavailableLabel: '{date}, unavailable',
    slotUnavailableLabel: '{time}, unavailable',
    unavailableHelp: '{name} isn’t available on this day. Please choose another day.',
    unavailableHelpAnyone: 'No stylist is available on this day. Please choose another day.',
    timeTaken: 'Sorry — {time} on {date} is no longer available. Please choose another time.',
    timeTakenCard: 'Nothing has been taken from your card: any hold placed for that time is being released.',
    noticeHint: {
      one: 'Online requests need at least {count} hour’s notice. For an earlier time today, please call the salon.',
      other: 'Online requests need at least {count} hours’ notice. For an earlier time today, please call the salon.',
    },
  },
  confirm: {
    summary: 'Booking Summary',
    phoneLabel: 'Your phone number',
    phoneHelp: 'The salon uses this to contact you about your booking. It is saved to your account.',
    phonePlaceholder: '07XXX XXX XXX',
    phoneRequired: 'Please add a phone number so the salon can contact you about your booking.',
    phoneInvalid: 'Please enter a valid phone number, for example 07700 900123.',
    service: 'Service',
    consultationFor: 'Consultation for',
    stylist: 'Stylist',
    date: 'Date',
    time: 'Time',
    totalPrice: 'Price',
    priceChanged: 'The price has been updated to the current price list. Please check it and confirm again.',
    patchTestTitle: 'Consultation & Patch Test required',
    patchTestBody: 'Colour services need a completed consultation & patch test at least 48 hours beforehand.',
    patchTestExpired: 'Colour services need a completed consultation & patch test at least 48 hours beforehand (your previous test has expired).',
    bookPatchTestFirst: 'Book Consultation & Patch Test first',
    confirmBooking: 'Confirm Booking',
    confirmNewPrice: 'Confirm at the new price',
    processing: 'Processing…',
    genericError: 'Something went wrong. Please try again, or call the salon.',
    bookingFailed: 'Booking failed. Please try again.',
  },
  deposit: {
    now: 'Deposit, taken if we confirm',
    rest: 'Pay the rest in the salon',
    /** Fine print under the rest, as the price carries it (pricing.vatExcluded / subjectToConsultation). */
    restVatExcluded: 'VAT excluded',
    restMayChange: 'Final price confirmed at your consultation',
    /**
     * What the customer agrees to, shown before the card form (Consumer
     * Contracts Regulations 2013): nothing is paid now, when the deposit is
     * taken, and when it can be lost. Keep in step with legal.bookingTerms.
     */
    /** {hours}: SiteSettings.pendingResponseHours, the reply deadline (owner decision 2026-12-10). */
    payNothingNow: 'You pay nothing now. We place a hold on your card and take the {amount} deposit only when we confirm your booking; if we decline your request, or don’t confirm it within {hours} hours, it lapses and the hold is released.',
    /** {hours}: DEPOSIT_REFUND_NOTICE_HOURS (owner decision 2026-10-18). */
    refund: 'Cancel at least {hours} hours before your appointment for a full refund.',
    /** {hours}: DEPOSIT_REFUND_NOTICE_HOURS; {minutes}: LATE_ARRIVAL_CANCEL_MINUTES. */
    lateOrNoShow: 'If you cancel less than {hours} hours before your appointment, miss it, or are more than {minutes} minutes late without letting us know, we keep the deposit.',
    /** {hours}: ONLINE_CANCEL_NOTICE_HOURS. The requested time is already that close. */
    soonWarning: 'Your appointment is less than {hours} hours away: once we confirm it, it can’t be cancelled online, and if you cancel, the deposit is kept.',
    /** {hours}: DEPOSIT_REFUND_NOTICE_HOURS. The requested time is already that close. */
    refundWarning: 'Your appointment is less than {hours} hours away: once we confirm it, the deposit is kept if you cancel.',
    termsLink: 'Read the full <link>booking terms</link>.',
    opensInNewTab: '(opens in a new tab)',
    cardLegend: 'Card details',
    cardLoading: 'Loading the secure card form…',
    cardLoadFailed: 'The card form could not be loaded. Please reload the page, or call the salon on {phone} to book.',
    cardSecure: 'Your card details go straight to Square, our payment provider. They never reach this website.',
    cardInvalid: 'Please check your card details and try again.',
    cardNotReady: 'The card form is still loading. Please wait a moment and try again.',
    unavailable: 'Online payment isn’t available right now, so this booking can’t be made online. Please call the salon on <link>{phone}</link> to book.',
    /** The order button states the obligation to pay (Consumer Contracts Regulations 2013, reg. 14(3)). */
    submit: 'Request booking – pay {amount} deposit if confirmed',
    submitNewPrice: 'Confirm new price – pay {amount} deposit if confirmed',
    verifying: 'Checking your card…',
    /** The same card submission was still being checked twice in a row: it is dropped, and the next try starts afresh. */
    pendingGiveUp: 'We still can’t confirm your card payment. Please check My Bookings — if your request isn’t there, reload this page and try again.',
  },
  done: {
    title: 'Booking Request Received!',
    /** {hours}: SiteSettings.pendingResponseHours (owner decision 2026-12-10). */
    body: 'Your request has been sent to the salon. We confirm requests within {hours} hours and will email you as soon as yours is confirmed. If we can’t confirm it in time, it lapses and any hold on your card is released.',
    alreadyRequested: 'You already have a request for this time — see My Bookings.',
    depositHeld: 'We’ve placed a {amount} hold on your card. It is only taken if the salon confirms your booking.',
    viewBookings: 'View My Bookings',
  },
} satisfies MessageTree;

export default booking;
