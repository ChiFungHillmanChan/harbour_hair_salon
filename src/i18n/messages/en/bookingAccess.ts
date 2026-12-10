import type { MessageTree } from '../../format';

/** Signing in or signing up inside the booking flow, and coming back to the same step (plan §5 A0). */
const bookingAccess = {
  signInToConfirm: 'Sign in to confirm your booking',
  /** The emailed link's outcome page, when the link came from a booking in progress. */
  continueBooking: 'Continue your booking',
  /** The panel at the confirm step for a visitor who has not signed in (owner decision 2026-12-10). */
  panel: {
    intro: 'Your choices are kept. Sign in or create an account to send this request; you come straight back here.',
    or: 'or',
    useEmail: 'Sign in with email',
    createAccount: 'Create an account',
    haveAccount: 'I already have an account',
    signIn: 'Sign in and continue',
    signingIn: 'Signing in…',
    create: 'Create account and continue',
    creating: 'Creating your account…',
    name: 'Full name',
    phone: 'Phone number',
    phoneHelp: 'The salon calls or texts this number about your booking.',
    passwordHelp: 'At least 8 characters.',
    forgotPassword: 'Forgot password?',
    privacy: 'We use your details to manage your bookings. See our <link>privacy notice</link>.',
  },
  /** The 6-digit email code, typed in the same panel. */
  code: {
    title: 'Confirm your email address',
    body: 'We have emailed a 6-digit code to {email}. Enter it here to send your booking request.',
    linkToo: 'You can also press the button in that email: it brings you back to this booking.',
    label: 'Confirmation code',
    submit: 'Confirm and continue',
    checking: 'Checking…',
    resend: 'Email me a new code',
    sending: 'Sending…',
    sent: 'We have sent a new code to {email}. It works for 10 minutes.',
    FORMAT: 'Please enter the 6 digits from the email.',
    WRONG: { one: 'That code is not right. You have {count} more try.', other: 'That code is not right. You have {count} more tries.' },
    TOO_MANY_ATTEMPTS: 'Too many wrong codes. Please ask for a new code.',
    EXPIRED: 'This code has expired or been replaced. Please ask for a new code.',
    SEND_RATE_LIMITED: 'Too many codes requested. Please try again in an hour.',
    SEND_DAILY_LIMIT: 'You have asked for the most codes allowed today. Please use the button in the email we sent, or try again tomorrow.',
    TRY_RATE_LIMITED: 'Too many tries. Please wait 15 minutes and try again.',
    SEND_FAILED: 'We could not send the email. Please try again later, or call the salon to book.',
    CHECK_FAILED: 'We could not check the code just now. Please try again in a moment.',
  },
  /** The time a returning customer had chosen went while they were signing in. */
  nearest: {
    title: 'The nearest free times',
    choose: 'Choose {time} on {date}',
  },
  /** The homepage's booking buttons (owner decision 2026-12-10: no marketplace buttons, add WhatsApp). */
  home: {
    intro: 'Book online in a minute, call us, or message us on WhatsApp.',
    bookOnline: 'Book online',
    whatsApp: 'WhatsApp us',
    whatsAppMessage: "I'd like to book",
  },
} satisfies MessageTree;

export default bookingAccess;
