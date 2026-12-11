import test from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../load-server-module';
import { translator, type Namespace } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';
import { placeholderEmailFor } from '../../app/lib/walk-in-customer';

// Admin → Customers lists every customer with a tier select (owner decision
// 2026-12-10; moved from Admin → Users the same day): email sign-ups and
// walk-ins as well as Google accounts. Making a customer an admin stays a
// Google-only button, and every row opens the customer's record.

type Element = { type: unknown; props: Record<string, unknown> };
function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children)];
}
function text(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (!node || typeof node !== 'object' || !('props' in node)) return '';
  return text((node as Element).props.children);
}

/** Found by type in the tree (the list renders them, the test never calls them). */
const CustomerTierSelect = () => null;
const TierBadge = () => null;
const Link = () => null;
const promote = { bind: (_: unknown, id: string) => `promote:${id}` };

const ROWS = [
  { id: 'google', name: 'Gina', email: 'gina@gmail.test', phone: null, customerTier: 'NONE', oauthAccounts: [{ id: 'oa-1' }] },
  { id: 'email', name: 'Ellie', email: 'ellie@example.test', phone: '07700 900001', customerTier: 'VIP1', oauthAccounts: [] },
  { id: 'walk-in', name: 'Wendy', email: placeholderEmailFor('abc'), phone: '07700 900002', customerTier: 'CLOSE', oauthAccounts: [] },
];

function load(locale: Locale = 'en-GB') {
  const queries: Record<string, unknown>[] = [];
  const list = loadServerModule<typeof import('../../components/admin/AdminCustomerList')>('src/components/admin/AdminCustomerList.tsx', {
    '@/app/lib/prisma': { __esModule: true, default: { user: { findMany: async (args: Record<string, unknown>) => { queries.push(args); return ROWS; } } }, getDatabaseProvider: () => 'postgresql' },
    '@/app/actions/admin': { promoteGoogleUserToAdmin: promote },
    '@/components/admin/CustomerTierSelect': { CustomerTierSelect },
    '@/components/admin/TierBadge': { TierBadge },
    '@/components/admin/Pagination': { Pagination: () => null },
    '@/components/admin/AdminResponsiveTable': { AdminResponsiveTable: (props: Record<string, unknown>) => ({ type: 'table', props }) },
    '@/i18n/link': { __esModule: true, default: Link },
    '@/i18n/server': { getLocale: async () => locale, getT: async (namespace: Namespace) => translator(locale, namespace) },
  });
  return { list, queries };
}

test('email and walk-in customers are listed with Google ones, each with its tier select', async () => {
  const { list, queries } = load();
  const nodes = elements(await list.AdminCustomerList({ q: '', filter: 'ALL', page: 1, pageQuery: {} }));
  const selects = nodes.filter((node) => node.type === CustomerTierSelect).map((node) => [node.props.userId, node.props.tier]);
  assert.deepEqual(selects, [['google', 'NONE'], ['email', 'VIP1'], ['walk-in', 'CLOSE']]);
  // The query asks for customers only, never erased ones.
  const where = JSON.stringify(queries[0].where);
  assert.match(where, /"role":"USER"/);
  assert.match(where, /erased\.invalid/);
  // Only the Google customer can be made an admin.
  const forms = nodes.filter((node) => node.type === 'form' && typeof node.props.action === 'string' && String(node.props.action).startsWith('promote:'));
  assert.deepEqual(forms.map((node) => node.props.action), ['promote:google']);
  // A walk-in's placeholder address is never shown.
  const page = text(nodes[0]);
  assert.doesNotMatch(page, /walk-in\.harbourhair\.invalid/);
  assert.match(page, /No email/);
  assert.match(page, /Walk-in/);
  for (const label of ['All', 'Google', 'Email', 'Walk-in', 'VIP 1', 'VIP 2', 'Close customers']) assert.ok(nodes.some((node) => node.type === Link && text(node) === label), label);
  assert.ok(!nodes.some((node) => text(node) === 'Has a tier'), 'no single tier filter any more');
  const records = nodes.filter((node) => node.type === Link && text(node) === 'Open record').map((node) => node.props.href);
  assert.deepEqual(records, ['/admin/customers/google', '/admin/customers/email', '/admin/customers/walk-in']);
});

test('the filter and search reach the query, and the filter links keep the search', async () => {
  const { list, queries } = load();
  const nodes = elements(await list.AdminCustomerList({ q: 'wendy', filter: 'WALK_IN', page: 2, pageQuery: {} }));
  assert.equal(queries[0].skip, 25);
  assert.match(JSON.stringify(queries[0].where), /walk-in\.harbourhair\.invalid/);
  const closeLink = nodes.find((node) => node.type === Link && text(node) === 'Close customers');
  assert.equal(closeLink?.props.href, '/admin/customers?q=wendy&kind=CLOSE');
  const form = nodes.find((node) => node.type === 'form' && node.props.action === '/admin/customers');
  assert.ok(form, 'the search stays on Admin → Customers');
  const current = nodes.find((node) => node.type === Link && node.props['aria-current'] === 'page');
  assert.equal(text(current), 'Walk-in');
});

test('the list reads in Chinese too', async () => {
  const nodes = elements(await load('zh-HK').list.AdminCustomerList({ q: '', filter: 'ALL', page: 1, pageQuery: {} }));
  const page = text(nodes[0]);
  for (const word of ['顧客', 'VIP 1', '熟客', '沒有電郵', '打開紀錄']) assert.ok(page.includes(word), word);
});
