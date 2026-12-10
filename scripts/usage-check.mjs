#!/usr/bin/env node
// Usage check: how close the free plans are to their limits (security review
// 2026-12-10). Run ONLY when the developer asks for a usage / prod check;
// nothing schedules it, by the developer's decision.
//
//   node --env-file=.env scripts/usage-check.mjs
//
// Read-only: one Neon project read and Resend's sent-email list. It needs
// NEON_API_KEY and RESEND_API_KEY (both in the local .env) and prints numbers
// only, never a key or an address. Exit code 2 means "upgrade now".
//
// Limits (the plans the owner chose, CLAUDE.md §3):
//   Neon Free   100 CU-h a month per project; going over SUSPENDS the
//               database until the next month. 5 GB egress a month.
//   Resend Free 100 emails a day, 3,000 a month; past it, mail stops.
// "Very near" (UPGRADE) is the point where waiting for the next check is a risk.

const NEON_PROJECT_ID = process.env.NEON_PROJECT_ID_PRODUCTION || 'damp-wildflower-12426644';
const NEON_CU_HOURS = 100;
const NEON_UPGRADE_AT = 85; // projected CU-h for the month (CLAUDE.md §3: "if a month heads past ~85")
const NEON_EGRESS_BYTES = 5 * 1024 ** 3;
const RESEND_DAY = 100;
const RESEND_MONTH = 3000;
const RESEND_DAY_UPGRADE_AT = 70; // busiest day in the last 30 days
const RESEND_MONTH_UPGRADE_AT = 2500; // projected for the month

const results = [];
const report = (service, level, lines) => results.push({ service, level, lines });
const pct = (part, whole) => `${Math.round((part / whole) * 100)}%`;

async function neon() {
  const key = process.env.NEON_API_KEY;
  if (!key) return report('Neon', 'UNKNOWN', ['NEON_API_KEY is not set: run with --env-file=.env']);
  const res = await fetch(`https://console.neon.tech/api/v2/projects/${NEON_PROJECT_ID}`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
  if (!res.ok) return report('Neon', 'UNKNOWN', [`Neon API answered ${res.status}`]);
  const { project } = await res.json();
  const start = new Date(project.consumption_period_start);
  const end = new Date(project.consumption_period_end);
  const now = new Date();
  const used = project.compute_time_seconds / 3600;
  const elapsed = Math.max((now - start) / 86_400_000, 0.5);
  const days = (end - start) / 86_400_000;
  const projected = (used / elapsed) * days;
  const egress = project.data_transfer_bytes ?? 0;
  const level = projected >= NEON_UPGRADE_AT || used >= NEON_UPGRADE_AT || egress >= 0.85 * NEON_EGRESS_BYTES ? 'UPGRADE' : projected >= 70 ? 'WATCH' : 'OK';
  report('Neon (database)', level, [
    `${used.toFixed(1)} of ${NEON_CU_HOURS} CU-h used since ${start.toISOString().slice(0, 10)} (${pct(used, NEON_CU_HOURS)}), ${(used / elapsed).toFixed(2)} a day`,
    `projected for the month: ${projected.toFixed(0)} CU-h (upgrade at ${NEON_UPGRADE_AT}; over ${NEON_CU_HOURS} suspends the database)`,
    `egress ${(egress / 1024 ** 2).toFixed(0)} MB of 5 GB`,
    ...(level === 'UPGRADE' ? ['→ move to Neon Launch now (Vercel → Storage → the Neon integration → Settings; about US$7/month)'] : []),
  ]);
}

async function resend() {
  const key = process.env.RESEND_API_KEY;
  if (!key) return report('Resend', 'UNKNOWN', ['RESEND_API_KEY is not set: run with --env-file=.env']);
  const now = new Date();
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const stamps = [];
  let after = null;
  for (let page = 0; page < 40; page++) {
    const url = new URL('https://api.resend.com/emails');
    url.searchParams.set('limit', '100');
    if (after) url.searchParams.set('after', after);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) return report('Resend', 'UNKNOWN', [`Resend API answered ${res.status}`]);
    const body = await res.json();
    const rows = body.data ?? [];
    for (const row of rows) stamps.push(new Date(row.created_at.replace(' ', 'T').replace(/\+00$/, 'Z')));
    if (!body.has_more || rows.length === 0 || stamps.at(-1) < since) break;
    after = rows.at(-1).id;
    await new Promise((resolve) => setTimeout(resolve, 150)); // Resend allows 10 requests a second
  }
  const last24h = stamps.filter((at) => now - at < 86_400_000).length;
  const perDay = new Map();
  for (const at of stamps.filter((stamp) => stamp >= since)) perDay.set(at.toISOString().slice(0, 10), (perDay.get(at.toISOString().slice(0, 10)) ?? 0) + 1);
  const busiest = Math.max(0, ...perDay.values());
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthDays = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) - monthStart;
  const thisMonth = stamps.filter((at) => at >= monthStart).length;
  const projected = thisMonth / Math.max((now - monthStart) / monthDays, 1 / 31);
  const level = busiest >= RESEND_DAY_UPGRADE_AT || last24h >= RESEND_DAY_UPGRADE_AT || projected >= RESEND_MONTH_UPGRADE_AT ? 'UPGRADE' : busiest >= 50 || projected >= 1500 ? 'WATCH' : 'OK';
  report('Resend (email)', level, [
    `last 24 hours: ${last24h} of ${RESEND_DAY} a day; busiest day in 30 days: ${busiest} (${pct(busiest, RESEND_DAY)})`,
    `this month: ${thisMonth}, projected ${projected.toFixed(0)} of ${RESEND_MONTH}`,
    ...(level === 'UPGRADE' ? ['→ move to Resend Pro now (resend.com → Settings → Billing; US$20/month, 50,000 a month, no daily cap)'] : []),
  ]);
}

for (const check of [neon, resend]) {
  try {
    await check();
  } catch (error) {
    report(check.name, 'UNKNOWN', [`check failed: ${error instanceof Error ? error.name : 'error'}`]);
  }
}
report('Not measured here', 'MANUAL', [
  'Vercel: alert emails at 50/75/100% of the US$10 on-demand budget (nothing pauses)',
  'Upstash Redis free tier and R2 storage: check their consoles if traffic has grown a lot',
]);

for (const { service, level, lines } of results) {
  console.log(`[${level}] ${service}`);
  for (const line of lines) console.log(`    ${line}`);
}
process.exitCode = results.some((row) => row.level === 'UPGRADE') ? 2 : 0;
