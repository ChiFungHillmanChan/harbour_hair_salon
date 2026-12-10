/**
 * WhatsApp click-to-chat (https://wa.me/<number>?text=…) for the salon's
 * phone, as set in Admin → Settings (owner decision 2026-12-10: the homepage
 * offers WhatsApp instead of the marketplace buttons). wa.me wants the full
 * international number as digits only: a UK "07…" becomes "447…", a "+44"
 * or "0044" loses its prefix. Anything that is not a plausible number (E.164
 * allows 8–15 digits) gives no link at all rather than a broken one.
 */
export function whatsAppNumber(phone: string): string | null {
  const compact = phone.trim().replace(/[\s().-]/g, '');
  let digits: string;
  if (compact.startsWith('+')) digits = compact.slice(1);
  else if (compact.startsWith('00')) digits = compact.slice(2);
  else if (compact.startsWith('0')) digits = `44${compact.slice(1)}`;
  else digits = compact;
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/** The click-to-chat link with `message` typed in for the customer, or null without a usable number. */
export function whatsAppHref(phone: string, message: string): string | null {
  const number = whatsAppNumber(phone);
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : null;
}
