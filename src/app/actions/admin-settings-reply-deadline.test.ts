import test from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';

// The reply deadline for online booking requests (owner decision 2026-12-10):
// Admin → Settings saves it, audited, from 2 to 168 whole hours.
const STORED = { phone: '01234567890', bookingEnabled: false, pendingResponseHours: 24 };

function fixture(fields: Record<string, string>, role = 'ADMIN') {
  const saved: Record<string, unknown> = { ...STORED };
  const audits: Record<string, unknown>[] = [];
  let reads = 0;
  const tx = {
    auditEvent: { create: async ({ data }: { data: { metadataJson: string } }) => { audits.push(JSON.parse(data.metadataJson)); return { id: 'audit' }; } },
    siteSettings: {
      findUnique: async () => (reads++, { bookingEnabled: saved.bookingEnabled }),
      upsert: async ({ update }: { update: Record<string, unknown> }) => { Object.assign(saved, update); return saved; },
    },
    calendarConnection: { count: async () => 0 },
  };
  const actions = loadServerModule<typeof import('./admin-settings')>('src/app/actions/admin-settings.ts', {
    '@/app/lib/prisma': { $transaction: async (run: (client: unknown) => Promise<unknown>) => run(tx) },
    '@/app/lib/session': { verifySession: async () => ({ role, userId: 'admin1' }) },
    '@/app/services/integration-readiness': {},
    '@/app/services/operations-readiness': {},
    'next/cache': { updateTag() {}, revalidatePath() {} },
  });
  const form = new FormData();
  form.set('phone', '09876543210');
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return { save: () => actions.updateSiteSettings({ status: 'idle' }, form), saved, audits, reads: () => reads };
}

test('the reply deadline saves as whole hours and is audited', async () => {
  for (const [typed, hours] of [['48', 48], ['2', 2], ['168', 168], [' 24 ', 24]] as const) {
    const f = fixture({ pendingResponseHours: typed });
    assert.deepEqual(await f.save(), { status: 'success' }, typed);
    assert.equal(f.saved.pendingResponseHours, hours, typed);
    assert.equal(f.audits.length, 1);
    assert.equal(f.audits[0].pendingResponseHours, hours);
  }
});

test('hours outside 2–168, or not a whole number, are refused by name and nothing is saved', async () => {
  for (const typed of ['1', '0', '169', '12.5', '', 'twelve', '1e2', '-24']) {
    const f = fixture({ pendingResponseHours: typed });
    const result = await f.save();
    assert.equal(result.status, 'error', typed);
    assert.equal('message' in result && result.message, 'Reply to booking requests within (hours): Enter a whole number of hours from 2 to 168.', typed);
    assert.deepEqual(f.saved, STORED, typed);
    assert.equal(f.audits.length, 0);
  }
});

test('a form without the box leaves the stored deadline alone', async () => {
  const f = fixture({});
  assert.deepEqual(await f.save(), { status: 'success' });
  assert.equal(f.saved.pendingResponseHours, 24);
  assert.equal('pendingResponseHours' in f.audits[0], false);
});

test('only an admin can change it, refused before any read', async () => {
  const f = fixture({ pendingResponseHours: '48' }, 'CUSTOMER');
  await assert.rejects(f.save(), /Unauthorized/);
  assert.equal(f.reads(), 0);
  assert.deepEqual(f.saved, STORED);
});
