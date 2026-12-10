import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesWhere } from '../../test/prisma-where';
import { customerFilterFrom, customerKind, customerListWhere, loadAdminCustomers, type CustomerFilter } from './admin-customer-list';
import { erasedEmailFor } from '../lib/customer-erasure';
import { placeholderEmailFor } from '../lib/walk-in-customer';

// Admin → Users lists EVERY customer (owner decision 2026-12-10): Google,
// email sign-up and walk-ins staff entered, never an administrator or an
// erased account, so any customer can be given a tier.

type Row = { id: string; role: string; name: string | null; email: string; phone: string | null; customerTier: string; google: boolean; createdAt: Date };

const ROWS: Row[] = [
  { id: 'google', role: 'USER', name: 'Gina Google', email: 'gina@gmail.test', phone: null, customerTier: 'NONE', google: true, createdAt: new Date('2026-12-01') },
  { id: 'email', role: 'USER', name: 'Ellie Email', email: 'ellie@example.test', phone: '07700 900001', customerTier: 'VIP1', google: false, createdAt: new Date('2026-12-02') },
  { id: 'walk-in', role: 'USER', name: 'Wendy Walk-in', email: placeholderEmailFor('abc'), phone: '07700 900002', customerTier: 'CLOSE', google: false, createdAt: new Date('2026-12-03') },
  { id: 'erased', role: 'USER', name: 'Erased customer', email: erasedEmailFor('erased'), phone: null, customerTier: 'NONE', google: false, createdAt: new Date('2026-12-04') },
  { id: 'admin', role: 'ADMIN', name: 'Owner', email: 'owner@example.test', phone: null, customerTier: 'NONE', google: true, createdAt: new Date('2026-12-05') },
];

/** prisma-where has no relation filters: the oauthAccounts some/none filter is the row's `google` flag. */
function withoutRelations(where: unknown): unknown {
  if (Array.isArray(where)) return where.map(withoutRelations);
  if (!where || typeof where !== 'object' || where instanceof Date) return where;
  return Object.fromEntries(Object.entries(where).map(([key, value]) => {
    if (key === 'oauthAccounts') {
      const relation = value as { some?: { provider: string }; none?: { provider: string } };
      assert.deepEqual(relation.some ?? relation.none, { provider: 'google' });
      return ['google', Boolean(relation.some)];
    }
    return [key, withoutRelations(value)];
  }));
}

const listed = (filter: CustomerFilter, q = '') =>
  ROWS.filter((row) => matchesWhere(row, withoutRelations(customerListWhere(filter, q, 'postgresql')) as Record<string, unknown>)).map((row) => row.id);

test('All lists Google, email and walk-in customers — never an administrator or an erased account', () => {
  assert.deepEqual(listed('ALL'), ['google', 'email', 'walk-in']);
});

test('each filter narrows to its kind or its one tier (client, 2026-12-10)', () => {
  assert.deepEqual(listed('GOOGLE'), ['google']);
  assert.deepEqual(listed('EMAIL'), ['email']);
  assert.deepEqual(listed('WALK_IN'), ['walk-in']);
  assert.deepEqual(listed('VIP1'), ['email']);
  assert.deepEqual(listed('VIP2'), []);
  assert.deepEqual(listed('CLOSE'), ['walk-in']);
});

test('search finds a customer by name (any case), address or phone, within the filter', () => {
  assert.deepEqual(listed('ALL', 'wendy'), ['walk-in']);
  assert.deepEqual(listed('ALL', 'ELLIE@EXAMPLE'), ['email']);
  assert.deepEqual(listed('ALL', '900002'), ['walk-in']);
  assert.deepEqual(listed('GOOGLE', 'wendy'), []);
  // An erased account is never found, even by its placeholder name.
  assert.deepEqual(listed('ALL', 'Erased'), []);
});

test('the filter parameter falls back to All; the kind follows the account', () => {
  assert.equal(customerFilterFrom('WALK_IN'), 'WALK_IN');
  assert.equal(customerFilterFrom('CLOSE'), 'CLOSE');
  // TIER was the old single "Has a tier" filter: an old link now shows everyone.
  for (const junk of [undefined, '', 'walk_in', 'ADMIN', 'TIER', 'NONE', ['VIP2', 'GOOGLE']]) assert.equal(customerFilterFrom(junk), Array.isArray(junk) ? 'VIP2' : 'ALL');
  assert.equal(customerKind({ email: 'x@gmail.test', googleLinked: true }), 'GOOGLE');
  assert.equal(customerKind({ email: placeholderEmailFor('z'), googleLinked: false }), 'WALK_IN');
  assert.equal(customerKind({ email: 'x@example.test', googleLinked: false }), 'EMAIL');
});

test('a page of rows carries the kind and tier, and says whether another page follows', async () => {
  const calls: Record<string, unknown>[] = [];
  const db = {
    user: {
      findMany: async (args: Record<string, unknown>) => {
        calls.push(args);
        return ROWS.filter((row) => row.role === 'USER' && row.id !== 'erased').map((row) => ({ ...row, oauthAccounts: row.google ? [{ id: 'oa' }] : [] }));
      },
    },
  };
  const page = await loadAdminCustomers(db as never, { filter: 'ALL', q: '', page: 2, provider: 'postgresql' });
  assert.deepEqual(page.rows.map((row) => [row.id, row.kind, row.tier]), [['google', 'GOOGLE', 'NONE'], ['email', 'EMAIL', 'VIP1'], ['walk-in', 'WALK_IN', 'CLOSE']]);
  assert.equal(page.hasMore, false);
  assert.equal(calls[0].take, 26);
  assert.equal(calls[0].skip, 25);
});
