import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../load-server-module';
import { translator, type Namespace } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';
import { computeBill } from '../../app/services/appointment-bill';
import type { CustomerProfile } from '../../app/services/customer-record';
import type { MediaStorage } from '../../app/lib/media-storage';

// Admin → Customers and a customer's record (plan §4): staff only, both
// languages, tier read-only, photos only through signed links, and a plain
// "photo storage is not set up" when production has no R2.

type Element = { type: unknown; props: Record<string, unknown> };

function render(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(render);
  if (!node || typeof node !== 'object' || !('props' in node)) return node;
  const element = node as Element;
  if (typeof element.type === 'function') return render((element.type as (props: unknown) => unknown)(element.props));
  return { ...element, props: { ...element.props, children: render(element.props.children) } };
}
function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children)];
}
function text(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join(' ');
  if (!node || typeof node !== 'object' || !('props' in node)) return '';
  return text((node as Element).props.children);
}

/** Client components appear as named placeholders carrying their props. */
const stub = (name: string) => ({ [name]: (props: Record<string, unknown>) => ({ type: name, props: { ...props, children: null } }) });
const i18n = (locale: Locale) => ({ getLocale: async () => locale, getT: async (namespace: Namespace) => translator(locale, namespace) });
const link = { __esModule: true, default: (props: Record<string, unknown>) => ({ type: 'a', props }) };

async function listPage(locale: Locale, options: { role?: 'ADMIN' | 'USER'; q?: string } = {}) {
  const calls: unknown[] = [];
  const page = loadServerModule<typeof import('../../app/[locale]/admin/customers/page')>('src/app/[locale]/admin/customers/page.tsx', {
    '@/app/lib/session': { requireAdmin: async () => { if (options.role === 'USER') throw new Error('NEXT_REDIRECT'); return { userId: 'owner', role: 'ADMIN' }; } },
    '@/app/lib/prisma': { getDatabaseProvider: () => 'postgresql' },
    '@/app/services/customer-record': {
      loadCustomerList: async (input: unknown) => {
        calls.push(input);
        return {
          rows: [
            { id: 'amy', name: 'Amy Lee', email: 'amy@example.test', phone: '07700 900123', tier: 'VIP2', createdAt: new Date('2026-11-01T10:00:00Z') },
            { id: 'walk', name: 'Walk In', email: null, phone: null, tier: 'NONE', createdAt: new Date('2026-10-01T10:00:00Z') },
          ],
          hasMore: true,
        };
      },
    },
    '@/components/admin/AdminResponsiveTable': { AdminResponsiveTable: (props: Record<string, unknown>) => ({ type: 'table', props }) },
    '@/components/admin/Pagination': stub('Pagination'),
    '@/i18n/server': i18n(locale),
    '@/i18n/link': link,
  });
  const tree = render(await page.default({ searchParams: Promise.resolve({ q: options.q, page: '2' }) }));
  return { nodes: elements(tree), text: text(tree), calls };
}

test('the customer list: staff only, searched by name/email/phone, newest first, paginated, in English', async () => {
  await assert.rejects(listPage('en-GB', { role: 'USER' }), /NEXT_REDIRECT/);
  const page = await listPage('en-GB', { q: '  amy ' });
  assert.deepEqual(page.calls, [{ q: 'amy', page: 2, provider: 'postgresql' }]);
  assert.match(page.text, /Customers/);
  assert.match(page.text, /Amy Lee/);
  assert.match(page.text, /07700 900123 · amy@example\.test/);
  assert.match(page.text, /VIP 2/);
  const links = page.nodes.filter((node) => node.type === 'a').map((node) => node.props.href);
  assert.deepEqual(links, ['/admin/customers/amy', '/admin/customers/walk']);
  const pagination = page.nodes.find((node) => node.type === 'Pagination')!;
  assert.deepEqual([pagination.props.page, pagination.props.hasMore, pagination.props.query], [2, true, { q: 'amy' }]);
});

test('the customer list in Chinese', async () => {
  const page = await listPage('zh-HK');
  assert.match(page.text, /客人/);
  assert.match(page.text, /打開紀錄/);
  assert.doesNotMatch(page.text, /list\.|Open record|Customers/);
  const form = page.nodes.find((node) => node.type === 'form')!;
  assert.equal(form.props.action, '/zh-hk/admin/customers');
});

const bill = (pence: number | null, paid = 0) => computeBill({
  priceAtBookingPence: pence, bookedLabel: 'Haircut', items: [], tierDiscountPercent: null, consultationCreditPence: null,
  depositCapturedPence: paid, depositRefundedPence: 0, salonPayments: [],
});

function profile(overrides: Partial<CustomerProfile['customer']> = {}): CustomerProfile {
  const record = {
    id: 'rec-1', appointmentId: 'a1', stylistId: 'ivan', date: new Date('2026-11-16T12:00:00Z'), summary: 'Root touch-up', formula: '6.1 + 20 vol, 35 min', notes: 'Sensitive scalp',
    createdAt: new Date(), stylist: { name: 'Ivan' },
    media: [
      { id: 'm-photo', kind: 'PHOTO', mimeType: 'image/jpeg', storageKey: 'customers/amy/rec-1/p.jpg', bytes: 1000, durationSec: null },
      { id: 'm-heic', kind: 'PHOTO', mimeType: 'image/heic', storageKey: 'customers/amy/rec-1/h.heic', bytes: 1000, durationSec: null },
      { id: 'm-video', kind: 'VIDEO', mimeType: 'video/mp4', storageKey: 'customers/amy/rec-1/v.mp4', bytes: 1000, durationSec: 12 },
    ],
  };
  const appointmentView = { id: 'a1', date: new Date('2026-11-16T10:00:00Z'), status: 'COMPLETED', stylistName: 'Ivan', serviceName: 'Haircut', bill: bill(4500, 2000) };
  return {
    customer: {
      id: 'amy', name: 'Amy Lee', phone: '07700 900123', email: 'amy@example.test', createdAt: new Date('2025-03-01T10:00:00Z'),
      tier: 'CLOSE', mediaConsentAt: new Date('2026-11-16T10:00:00Z'), notes: 'Allergic to PPD', ...overrides,
    },
    stats: { firstVisit: new Date('2025-04-01T10:00:00Z'), lastVisit: new Date('2026-11-16T10:00:00Z'), visits: 7, totalSpentPence: 32050, unpricedVisits: 1 },
    timeline: [
      { kind: 'appointment', date: appointmentView.date, appointment: appointmentView, records: [record] },
      { kind: 'record', date: new Date('2026-05-01T12:00:00Z'), record: { ...record, id: 'rec-2', appointmentId: null, summary: 'Fresha visit', formula: null, notes: null, media: [] } },
    ],
    appointmentOptions: [{ id: 'a1', date: appointmentView.date, serviceName: 'Haircut', stylistName: 'Ivan' }],
  };
}

async function recordPage(locale: Locale, options: { found?: CustomerProfile | null; storage?: boolean; role?: 'ADMIN' | 'USER' } = {}) {
  const signed: string[] = [];
  const storage: MediaStorage = {
    driver: 'r2', presignPut: () => ({ url: '', headers: {} }), head: async () => null, remove: async () => undefined,
    presignGet: (key) => { signed.push(key); return `https://acct.eu.r2.cloudflarestorage.com/bucket/${key}?X-Amz-Signature=sig`; },
  };
  const page = loadServerModule<typeof import('../../app/[locale]/admin/customers/[id]/page')>('src/app/[locale]/admin/customers/[id]/page.tsx', {
    'next/navigation': { notFound: () => { throw new Error('NEXT_NOT_FOUND'); } },
    '@/app/lib/session': { requireAdmin: async () => { if (options.role === 'USER') throw new Error('NEXT_REDIRECT'); return { userId: 'owner', role: 'ADMIN' }; } },
    '@/app/lib/prisma': { __esModule: true, default: { stylist: { findMany: async () => [{ id: 'ivan', name: 'Ivan' }] } } },
    '@/app/lib/media-storage': { getMediaStorage: () => (options.storage === false ? null : storage) },
    '@/app/services/customer-record': { loadCustomerProfile: async () => (options.found === undefined ? profile() : options.found) },
    '@/components/admin/customers/CustomerNotesForm': stub('CustomerNotesForm'),
    '@/components/admin/customers/MediaConsentToggle': stub('MediaConsentToggle'),
    '@/components/admin/customers/TreatmentRecordForm': stub('TreatmentRecordForm'),
    '@/components/admin/customers/TreatmentMediaUploader': stub('TreatmentMediaUploader'),
    '@/components/admin/customers/TreatmentMediaDeleteButton': stub('TreatmentMediaDeleteButton'),
    '@/i18n/server': i18n(locale),
    '@/i18n/link': link,
  });
  const tree = render(await page.default({ params: Promise.resolve({ id: 'amy' }) }));
  return { nodes: elements(tree), text: text(tree), signed };
}

test('a customer’s record: contact, tier (read-only), visits, total spent, notes, consent and the timeline', async () => {
  const page = await recordPage('en-GB');
  for (const expected of [/Amy Lee/, /07700 900123/, /amy@example\.test/, /Tier: Close customer/, /Visits\s+7/, /Total spent\s+£320\.50/, /1 completed visit has no recorded price/,
    /Completed/, /Haircut\s+·\s+£45\.00/, /Total £45\.00 · paid £20\.00/, /Root touch-up/, /Formula:\s+6\.1 \+ 20 vol, 35 min/, /Notes:\s+Sensitive scalp/,
    /Treatment record \(no booking\)/, /Fresha visit/]) {
    assert.match(page.text, expected);
  }
  assert.ok(!page.nodes.some((node) => node.type === 'select' && String(node.props.name ?? '').includes('tier')), 'no tier control here: tier editing lives elsewhere');
  const notes = page.nodes.find((node) => node.type === 'CustomerNotesForm')!;
  assert.deepEqual([notes.props.userId, notes.props.initial], ['amy', 'Allergic to PPD']);
  const consent = page.nodes.find((node) => node.type === 'MediaConsentToggle')!;
  assert.deepEqual([consent.props.consentAt, consent.props.hasMedia], ['2026-11-16T10:00:00.000Z', true]);
  const forms = page.nodes.filter((node) => node.type === 'TreatmentRecordForm');
  assert.equal(forms.length, 3, 'one to add, one per record to edit or delete');
});

test('photos and videos only through signed links: an <img> for JPEG, a link for HEIC, a <video> for clips', async () => {
  const page = await recordPage('en-GB');
  assert.deepEqual(page.signed, ['customers/amy/rec-1/p.jpg', 'customers/amy/rec-1/h.heic', 'customers/amy/rec-1/v.mp4']);
  const images = page.nodes.filter((node) => node.type === 'img');
  assert.equal(images.length, 1);
  assert.match(String(images[0].props.src), /X-Amz-Signature=/);
  assert.equal(page.nodes.filter((node) => node.type === 'video').length, 1);
  assert.ok(page.nodes.some((node) => node.type === 'a' && /h\.heic/.test(String(node.props.href)) && /HEIC photo/.test(text(node))));
  assert.match(page.text, /12 s/);
  assert.equal(page.nodes.filter((node) => node.type === 'TreatmentMediaDeleteButton').length, 3);
  assert.equal(page.nodes.filter((node) => node.type === 'TreatmentMediaUploader').length, 2, 'consent given: each record can take uploads');
});

test('without consent there is no uploader, only the reason', async () => {
  const page = await recordPage('en-GB', { found: profile({ mediaConsentAt: null }) });
  assert.equal(page.nodes.filter((node) => node.type === 'TreatmentMediaUploader').length, 0);
  assert.match(page.text, /Record the customer’s consent before adding photos or videos/);
});

test('production without storage: the page says so, and shows or uploads no media', async () => {
  const page = await recordPage('zh-HK', { storage: false });
  assert.match(page.text, /未設定相片儲存/);
  assert.deepEqual(page.signed, []);
  assert.equal(page.nodes.filter((node) => node.type === 'img' || node.type === 'video' || node.type === 'TreatmentMediaUploader').length, 0);
});

test('an erased or unknown customer is not found, and only staff get this far', async () => {
  await assert.rejects(recordPage('en-GB', { found: null }), /NEXT_NOT_FOUND/);
  await assert.rejects(recordPage('en-GB', { role: 'USER' }), /NEXT_REDIRECT/);
});

test('the record in Chinese shows no English and no message keys', async () => {
  const page = await recordPage('zh-HK');
  for (const expected of [/等級：熟客/, /電話：07700 900123/, /到訪次數/, /總消費/, /已完成/, /配方：/, /護理紀錄（沒有預約）/]) assert.match(page.text, expected);
  assert.doesNotMatch(page.text, /profile\.|timeline\.|record\.|Total spent|Visits|Completed/);
});
