import { notFound } from 'next/navigation';
import Link from '@/i18n/link';
import prisma from '@/app/lib/prisma';
import { requireAdmin } from '@/app/lib/session';
import { getMediaStorage, type MediaStorage } from '@/app/lib/media-storage';
import { isBrowserViewablePhoto } from '@/app/lib/media-limits';
import { loadCustomerProfile, type TreatmentRecordView } from '@/app/services/customer-record';
import { salonDateKey } from '@/app/services/salon-time';
import { formatGBP } from '@/app/services/pricing/money';
import { CustomerNotesForm } from '@/components/admin/customers/CustomerNotesForm';
import { MediaConsentToggle } from '@/components/admin/customers/MediaConsentToggle';
import { TreatmentRecordForm, type RecordFormOption } from '@/components/admin/customers/TreatmentRecordForm';
import { TreatmentMediaUploader } from '@/components/admin/customers/TreatmentMediaUploader';
import { TreatmentMediaDeleteButton } from '@/components/admin/customers/TreatmentMediaDeleteButton';
import { formatSalonMediumDate } from '@/i18n/dates';
import { getLocale, getT } from '@/i18n/server';
import type { Translate } from '@/i18n/translator';
import type { Messages } from '@/i18n/messages';

export const dynamic = 'force-dynamic';

/**
 * Admin → Customers → one customer's record (plan §4, owner decision
 * 2026-12-10): contact details, tier (read-only here), first and last visit,
 * visits, total spent (computeBill over COMPLETED bookings), long-term notes,
 * photo consent, and the timeline of bookings with their treatment records,
 * photos and videos, plus records not tied to a booking. Staff only; an erased
 * account is "not found". Photos and videos are shown through 5-minute signed
 * links made here, never public URLs.
 */
export default async function AdminCustomerRecordPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const [{ id }, locale, t, tt] = await Promise.all([params, getLocale(), getT('customerRecords'), getT('tiers')]);
  const profile = await loadCustomerProfile(id);
  if (!profile) notFound();
  const stylists = await prisma.stylist.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
  const storage = getMediaStorage();
  const { customer, stats, timeline } = profile;
  const date = (value: Date) => formatSalonMediumDate(locale, value);
  const money = (pence: number) => formatGBP(pence, locale);
  const hasMedia = timeline.some((entry) => (entry.kind === 'record' ? [entry.record] : entry.records).some((record) => record.media.length > 0));

  const stylistOptions: RecordFormOption[] = stylists.map((stylist) => ({ id: stylist.id, label: stylist.name }));
  const appointmentOptions: RecordFormOption[] = profile.appointmentOptions.map((row) => ({ id: row.id, label: `${date(row.date)} · ${row.stylistName} · ${row.serviceName}` }));
  const blankRecord = { date: salonDateKey(new Date()), appointmentId: '', stylistId: '', summary: '', formula: '', notes: '' };

  const recordBlock = (record: TreatmentRecordView) => (
    <div key={record.id} className="mt-3 rounded-lg border border-zinc-200 bg-white p-3">
      <p className="text-sm font-medium text-zinc-900">
        {date(record.date)}{record.stylist ? ` · ${record.stylist.name}` : ''}{record.summary ? ` · ${record.summary}` : ''}
      </p>
      {record.formula && <p className="mt-1 whitespace-pre-line text-sm text-zinc-700"><span className="font-medium">{t('record.formulaLabel')}</span> {record.formula}</p>}
      {record.notes && <p className="mt-1 whitespace-pre-line text-sm text-zinc-700"><span className="font-medium">{t('record.notesLabel')}</span> {record.notes}</p>}
      {storage && <MediaGallery record={record} storage={storage} t={t} />}
      {storage && (customer.mediaConsentAt
        ? <TreatmentMediaUploader recordId={record.id} />
        : <p className="mt-2 text-xs text-zinc-500">{t('media.noConsent')}</p>)}
      <div className="mt-3">
        <TreatmentRecordForm userId={customer.id} recordId={record.id} appointments={appointmentOptions} stylists={stylistOptions} initial={{
          date: salonDateKey(record.date), appointmentId: record.appointmentId ?? '', stylistId: record.stylistId ?? '',
          summary: record.summary ?? '', formula: record.formula ?? '', notes: record.notes ?? '',
        }} />
      </div>
    </div>
  );

  return (
    <div className="p-3 sm:p-6 lg:p-8 max-w-5xl space-y-6">
      <div>
        <Link href="/admin/customers" className="text-sm text-zinc-600 underline">{t('profile.back')}</Link>
        <h1 className="mt-2 text-2xl sm:text-3xl font-serif font-bold text-zinc-900">{customer.name || t('list.fallbackName')}</h1>
        <p className="mt-1 text-sm text-zinc-600">{t('profile.joined', { date: date(customer.createdAt) })}</p>
      </div>

      <section aria-labelledby="customer-contact" className="grid grid-cols-1 gap-4 rounded-lg border border-zinc-200 bg-white p-4 shadow sm:grid-cols-2">
        <div>
          <h2 id="customer-contact" className="text-sm font-semibold text-zinc-900">{t('profile.contact')}</h2>
          <p className="mt-1 text-sm text-zinc-700">{t('profile.phone', { value: customer.phone || t('profile.noPhone') })}</p>
          <p className="mt-1 break-all text-sm text-zinc-700">{t('profile.email', { value: customer.email || t('profile.noEmail') })}</p>
          <p className="mt-1 text-sm text-zinc-700">{t('profile.tier', { value: tt.dynamic(`label.${customer.tier}`, undefined, customer.tier) })}</p>
        </div>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div><dt className="text-zinc-500">{t('profile.stats.firstVisit')}</dt><dd className="font-medium text-zinc-900">{stats.firstVisit ? date(stats.firstVisit) : t('profile.stats.none')}</dd></div>
          <div><dt className="text-zinc-500">{t('profile.stats.lastVisit')}</dt><dd className="font-medium text-zinc-900">{stats.lastVisit ? date(stats.lastVisit) : t('profile.stats.none')}</dd></div>
          <div><dt className="text-zinc-500">{t('profile.stats.visits')}</dt><dd className="font-medium text-zinc-900">{stats.visits}</dd></div>
          <div><dt className="text-zinc-500">{t('profile.stats.totalSpent')}</dt><dd className="font-medium text-zinc-900">{money(stats.totalSpentPence)}</dd></div>
          {stats.unpricedVisits > 0 && <p className="col-span-2 text-xs text-zinc-500">{t('profile.stats.unpriced', { count: stats.unpricedVisits })}</p>}
        </dl>
      </section>

      <section aria-label={t('notes.title')} className="grid grid-cols-1 gap-6 rounded-lg border border-zinc-200 bg-white p-4 shadow md:grid-cols-2">
        <CustomerNotesForm userId={customer.id} initial={customer.notes} />
        <MediaConsentToggle userId={customer.id} consentAt={customer.mediaConsentAt?.toISOString() ?? null} hasMedia={hasMedia} />
      </section>

      {!storage && <p role="status" className="rounded border border-zinc-300 bg-zinc-100 px-3 py-2 text-sm text-zinc-800">{t('storage.notConfigured')}</p>}

      <section aria-labelledby="customer-timeline" className="space-y-4">
        <h2 id="customer-timeline" className="text-lg font-bold text-zinc-900">{t('timeline.title')}</h2>
        <TreatmentRecordForm userId={customer.id} appointments={appointmentOptions} stylists={stylistOptions} initial={blankRecord} />
        {timeline.length === 0 && <p className="text-sm text-zinc-500">{t('timeline.empty')}</p>}
        <ol className="space-y-4">
          {timeline.map((entry) => entry.kind === 'appointment' ? (
            <li key={`a-${entry.appointment.id}`} className="rounded-lg border border-zinc-200 bg-zinc-50 p-4">
              <p className="text-sm font-semibold text-zinc-900">
                {date(entry.appointment.date)} · {entry.appointment.stylistName} · {t.dynamic(`timeline.status.${entry.appointment.status}`, undefined, entry.appointment.status)}
              </p>
              <ul className="mt-1 text-sm text-zinc-700">
                {entry.appointment.bill.lines.map((line, index) => (
                  <li key={line.id ?? `booked-${index}`}>{(locale === 'zh-HK' && line.labelZh) || line.label} · {money(line.pricePence)}</li>
                ))}
              </ul>
              <p className="mt-1 text-sm text-zinc-700">
                {entry.appointment.bill.known
                  ? `${t('timeline.price', { amount: money(entry.appointment.bill.dueTotalPence) })} · ${t('timeline.paid', { amount: money(entry.appointment.bill.paidTotalPence) })}`
                  : `${entry.appointment.serviceName} · ${t('timeline.priceUnknown')}`}
              </p>
              {entry.records.map(recordBlock)}
            </li>
          ) : (
            <li key={`r-${entry.record.id}`} className="rounded-lg border border-zinc-200 bg-zinc-50 p-4">
              <p className="text-sm font-semibold text-zinc-900">{t('timeline.unlinked')}</p>
              {recordBlock(entry.record)}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

/** Thumbnails through 5-minute signed links: <img> for JPEG/PNG/WebP, a link for HEIC, <video> for clips. */
function MediaGallery({ record, storage, t }: { record: TreatmentRecordView; storage: MediaStorage; t: Translate<Messages['customerRecords']> }) {
  if (record.media.length === 0) return null;
  return (
    <ul aria-label={t('media.title')} className="mt-2 flex flex-wrap gap-3">
      {record.media.map((media) => {
        const url = storage.presignGet(media.storageKey);
        return (
          <li key={media.id} className="flex flex-col items-start gap-1">
            {media.kind === 'VIDEO' ? (
              <video src={url} controls playsInline preload="metadata" className="h-40 max-w-full rounded border border-zinc-200 bg-black" aria-label={t('media.video')} />
            ) : isBrowserViewablePhoto(media.mimeType) ? (
              <a href={url} target="_blank" rel="noopener noreferrer" aria-label={t('media.open')}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a private signed URL, never the image optimiser */}
                <img src={url} alt="" loading="lazy" className="h-28 w-28 rounded border border-zinc-200 object-cover" />
              </a>
            ) : (
              <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex h-28 w-28 items-center justify-center rounded border border-zinc-300 bg-white p-2 text-center text-xs text-zinc-700 underline">{t('media.heic')}</a>
            )}
            {media.kind === 'VIDEO' && media.durationSec != null && <span className="text-xs text-zinc-500">{t('media.seconds', { count: media.durationSec })}</span>}
            <TreatmentMediaDeleteButton mediaId={media.id} />
          </li>
        );
      })}
    </ul>
  );
}
