import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

// Client requests 2026-12 (docs/superpowers/plans/2026-12-10-client-requests-plan.md):
// the three schemas must carry the same fields, and each has its migration.
const PROVIDERS = ['vercel', 'dev', 'prod'] as const;
const MIGRATION = '20261210120000_client_requests_2026_12';
const block = (schema: string, model: string) => {
  const match = schema.match(new RegExp(`model ${model} \\{[\\s\\S]*?\\n\\}`));
  assert.ok(match, `model ${model} missing`);
  return match[0];
};

for (const provider of PROVIDERS) {
  const schema = readFileSync(`prisma/${provider}/schema.prisma`, 'utf8');

  test(`${provider}: customer tier fields default to NONE; tier snapshot on the appointment`, () => {
    const user = block(schema, 'User');
    assert.match(user, /\n\s+customerTier\s+String\s+@default\("NONE"\)/);
    for (const field of ['customerTierSetAt\\s+DateTime\\?', 'customerTierSetById\\s+String\\?', 'mediaConsentAt\\s+DateTime\\?', 'customerNotes\\s+String\\?']) {
      assert.match(user, new RegExp(`\\n\\s+${field}`));
    }
    const appointment = block(schema, 'Appointment');
    for (const field of ['tierAtBooking\\s+String\\?', 'tierDiscountPercent\\s+Int\\?', 'tierDiscountPence\\s+Int\\?']) {
      assert.match(appointment, new RegExp(`\\n\\s+${field}`));
    }
  });

  test(`${provider}: the reply deadline defaults to 24 hours; refunds carry a note`, () => {
    assert.match(block(schema, 'SiteSettings'), /\n\s+pendingResponseHours\s+Int\s+@default\(24\)/);
    const refund = block(schema, 'PaymentRefund');
    assert.match(refund, /\n\s+note\s+String\?/);
    assert.match(refund, /STAFF_REFUND/);
    assert.match(refund, /SQUARE_DASHBOARD/);
  });

  test(`${provider}: the new models exist; bill lines go with their appointment, salon payments outlive it`, () => {
    for (const model of ['AppointmentItem', 'AppointmentPayment', 'TreatmentRecord', 'TreatmentMedia', 'EmailVerificationCode']) block(schema, model);
    assert.match(block(schema, 'AppointmentItem'), /appointment\s+Appointment\s+@relation\(fields: \[appointmentId\], references: \[id\], onDelete: Cascade\)/);
    assert.match(block(schema, 'AppointmentPayment'), /appointment\s+Appointment\? @relation\(fields: \[appointmentId\], references: \[id\], onDelete: SetNull\)/);
    assert.match(block(schema, 'TreatmentMedia'), /\n\s+storageKey\s+String\s+@unique/);
    assert.match(block(schema, 'TreatmentMedia'), /\n\s+status\s+String\s+@default\("PENDING"\)/);
  });

  test(`${provider} has the client-requests migration`, () => {
    const file = `prisma/${provider}/migrations/${MIGRATION}/migration.sql`;
    assert.ok(existsSync(file), file);
    const sql = readFileSync(file, 'utf8');
    for (const name of ['customerTier', 'tierDiscountPercent', 'pendingResponseHours', 'AppointmentItem', 'AppointmentPayment', 'TreatmentRecord', 'TreatmentMedia', 'EmailVerificationCode']) {
      assert.match(sql, new RegExp(name), name);
    }
  });
}
