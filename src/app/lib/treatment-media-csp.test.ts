import test from 'node:test';
import assert from 'node:assert/strict';
import config from '../../../next.config';

// Treatment photos/videos load from, and upload to, the private R2 bucket's EU
// endpoint through signed links (lib/media-storage.ts), on the admin pages
// only. The public policy is unchanged, and the bank-challenge frame rule
// (frame-src https:) stays exactly as it is everywhere.

const R2_EU = 'https://*.eu.r2.cloudflarestorage.com';

async function policies() {
  const rules = await config.headers!();
  const parse = (policy: string) => new Map(policy.split(';').map((directive) => directive.trim()).filter(Boolean).map((directive) => {
    const [name, ...sources] = directive.split(/\s+/);
    return [name, sources] as const;
  }));
  const of = (source: string) => {
    const value = rules.find((rule) => rule.source === source)?.headers.find((header) => header.key === 'Content-Security-Policy')?.value;
    return value === undefined ? undefined : parse(value);
  };
  return { rules, of };
}

test('admin pages, in both languages, may view and upload treatment media on the R2 EU endpoint', async () => {
  const { rules, of } = await policies();
  const site = of('/(.*)')!;
  for (const source of ['/admin', '/admin/:path*', '/zh-hk/admin', '/zh-hk/admin/:path*']) {
    const admin = of(source);
    assert.ok(admin, source);
    assert.ok(rules.findIndex((rule) => rule.source === source) > rules.findIndex((rule) => rule.source === '/(.*)'), 'after the site rule, so it wins');
    for (const directive of ['img-src', 'media-src', 'connect-src']) assert.deepEqual(admin.get(directive), [...site.get(directive)!, R2_EU], `${source} ${directive}`);
    for (const [directive, sources] of site) {
      if (!['img-src', 'media-src', 'connect-src'].includes(directive)) assert.deepEqual(admin.get(directive), sources, `${source} ${directive} unchanged`);
    }
    assert.deepEqual(admin.get('frame-src'), ["'self'", 'https:'], 'frame-src keeps https: (binding rule, 2026-11-19)');
  }
});

test('the public site policy does not name the media endpoint', async () => {
  const { of } = await policies();
  for (const source of ['/(.*)', '/harbour-hair-3d.html']) {
    for (const [, sources] of of(source)!) assert.equal(sources.includes(R2_EU), false, source);
  }
});
