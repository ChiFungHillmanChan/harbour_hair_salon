import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { translator } from '../../i18n/messages';
import { erasedEmailFor } from '../lib/customer-erasure';

// Customer tiers are set by an administrator only (owner decision 2026-12-10):
// every customer can have one (Google, email or walk-in), never an admin, and
// every change is audited with the old and new tier.

type UserRow = { id: string; role: string; email: string; customerTier: string; customerTierSetAt?: Date | null; customerTierSetById?: string | null };

function fixture(options: { role?: string; users?: UserRow[]; raceTo?: string; failWrite?: boolean } = {}) {
  const users: UserRow[] = structuredClone(options.users ?? [
    { id: 'cust-1', role: 'USER', email: 'ann@example.test', customerTier: 'NONE' },
    { id: 'walk-in', role: 'USER', email: 'walkin-abc@walk-in.harbourhair.invalid', customerTier: 'NONE' },
    { id: 'admin-2', role: 'ADMIN', email: 'boss@example.test', customerTier: 'NONE' },
    { id: 'erased', role: 'USER', email: erasedEmailFor('erased'), customerTier: 'NONE' },
  ]);
  const calls = { sessions: 0, reads: 0, writes: [] as Record<string, unknown>[], audits: [] as Record<string, unknown>[], revalidated: [] as string[] };
  const tx = {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        calls.reads++;
        const row = users.find((user) => user.id === where.id);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (options.failWrite) throw new Error('database down');
        // Another admin got there first.
        if (options.raceTo) for (const user of users) if (user.id === where.id) user.customerTier = options.raceTo;
        const matched = users.filter((user) => user.id === where.id && user.role === where.role && user.customerTier === where.customerTier);
        for (const user of matched) Object.assign(user, data);
        calls.writes.push({ where, data });
        return { count: matched.length };
      },
    },
    auditEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.audits.push({ ...data, metadata: JSON.parse(data.metadataJson as string) });
        return { id: 'audit-1' };
      },
    },
  };
  const db = { ...tx, $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) };
  const actions = loadServerModule<typeof import('./admin-customer-tier')>('src/app/actions/admin-customer-tier.ts', {
    '@/app/lib/prisma': db,
    '@/app/lib/session': { verifySession: async () => { calls.sessions++; return { userId: 'admin-1', role: options.role ?? 'ADMIN' }; } },
    '@/app/lib/audit': loadServerModule<typeof import('../lib/audit')>('src/app/lib/audit.ts', { '@/app/lib/prisma': db }),
    '@/i18n/request': { getActionT: async (namespace: 'tiers') => translator('en-GB', namespace) },
    'next/cache': { revalidatePath: (path: string) => { calls.revalidated.push(path); } },
  });
  return { actions, users, calls };
}

const errorText = (code: string) => translator('en-GB', 'tiers').dynamic(`errors.${code}`);

test('an administrator sets a customer\'s tier: stamped with who and when, audited from → to', async () => {
  const f = fixture();
  assert.deepEqual(await f.actions.setCustomerTier('cust-1', 'VIP2'), { success: true, tier: 'VIP2' });
  const ann = f.users.find((user) => user.id === 'cust-1')!;
  assert.equal(ann.customerTier, 'VIP2');
  assert.equal(ann.customerTierSetById, 'admin-1');
  assert.ok(ann.customerTierSetAt instanceof Date);
  assert.deepEqual(f.calls.writes[0].where, { id: 'cust-1', role: 'USER', customerTier: 'NONE' }, 'only a customer, only from the tier read');
  assert.equal(f.calls.audits.length, 1);
  const [audit] = f.calls.audits;
  assert.equal(audit.action, 'USER.TIER_CHANGED');
  assert.equal(audit.actorUserId, 'admin-1');
  assert.equal(audit.targetType, 'User');
  assert.equal(audit.targetId, 'cust-1');
  assert.deepEqual(audit.metadata, { from: 'NONE', to: 'VIP2' });
  assert.ok(f.calls.revalidated.some((path) => path.endsWith('/admin/customers')));

  // Back to NONE is a change too.
  assert.deepEqual(await f.actions.setCustomerTier('cust-1', 'NONE'), { success: true, tier: 'NONE' });
  assert.deepEqual(f.calls.audits[1].metadata, { from: 'VIP2', to: 'NONE' });
});

test('walk-in customers can have a tier too', async () => {
  const f = fixture();
  assert.deepEqual(await f.actions.setCustomerTier('walk-in', 'CLOSE'), { success: true, tier: 'CLOSE' });
  assert.equal(f.users.find((user) => user.id === 'walk-in')!.customerTier, 'CLOSE');
});

test('anyone who is not an administrator is refused before any read', async () => {
  const f = fixture({ role: 'USER' });
  assert.deepEqual(await f.actions.setCustomerTier('cust-1', 'VIP2'), { success: false, error: errorText('UNAUTHORIZED') });
  assert.equal(f.calls.reads, 0);
  assert.deepEqual(f.calls.writes, []);
  assert.deepEqual(f.calls.audits, []);
  // A customer setting their own tier is the same refusal.
  const self = fixture({ role: 'USER', users: [{ id: 'admin-1', role: 'USER', email: 'me@example.test', customerTier: 'NONE' }] });
  assert.deepEqual(await self.actions.setCustomerTier('admin-1', 'VIP2'), { success: false, error: errorText('UNAUTHORIZED') });
  assert.equal(self.users[0].customerTier, 'NONE');
});

test('an administrator, an erased account or a missing one never gets a tier', async () => {
  const f = fixture();
  assert.deepEqual(await f.actions.setCustomerTier('admin-2', 'VIP1'), { success: false, error: errorText('NOT_CUSTOMER') });
  assert.deepEqual(await f.actions.setCustomerTier('erased', 'VIP1'), { success: false, error: errorText('ERASED') });
  assert.deepEqual(await f.actions.setCustomerTier('nobody', 'VIP1'), { success: false, error: errorText('NOT_FOUND') });
  assert.deepEqual(f.calls.writes, []);
  assert.deepEqual(f.calls.audits, []);
});

test('junk input is refused before the database is read', async () => {
  const f = fixture();
  for (const [userId, tier] of [['cust-1', 'VIP3'], ['cust-1', 'vip1'], ['cust-1', ''], ['', 'VIP1'], ['x'.repeat(200), 'VIP1'], [42, 'VIP1'], ['cust-1', null]] as const) {
    assert.deepEqual(await f.actions.setCustomerTier(userId as string, tier as string), { success: false, error: errorText('INVALID') }, JSON.stringify([userId, tier]));
  }
  assert.equal(f.calls.reads, 0);
});

test('the same tier again writes and audits nothing', async () => {
  const f = fixture({ users: [{ id: 'cust-1', role: 'USER', email: 'ann@example.test', customerTier: 'VIP1' }] });
  assert.deepEqual(await f.actions.setCustomerTier('cust-1', 'VIP1'), { success: true, tier: 'VIP1' });
  assert.deepEqual(f.calls.writes, []);
  assert.deepEqual(f.calls.audits, []);
});

test('a tier another admin changed in between is refused, not overwritten', async () => {
  const f = fixture({ raceTo: 'VIP1' });
  assert.deepEqual(await f.actions.setCustomerTier('cust-1', 'VIP2'), { success: false, error: errorText('STALE') });
  assert.equal(f.users.find((user) => user.id === 'cust-1')!.customerTier, 'VIP1');
  assert.deepEqual(f.calls.audits, []);
});

test('a database failure is reported, not swallowed as success', async () => {
  const f = fixture({ failWrite: true });
  const errors = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await f.actions.setCustomerTier('cust-1', 'VIP2'), { success: false, error: errorText('FAILED') });
  } finally {
    console.error = errors;
  }
});
