import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';

// Owner decision 2026-12-10 (plan §5 A1): the salon changes website prices in
// Admin, so a published price must reach EVERY page that shows one, in both
// languages, at once: home, /services, each category page, /book, the JSON-LD
// inside them, the sitemap. publishContentAction drops the root layout, which
// Next.js tags onto every page and route handler under it (implicit `/layout`
// tag), so /en-gb/… and /zh-hk/… are both covered without listing pages — a
// new page that shows prices is covered too. This pins that.

test('publishing a service price applies it in the transaction and refreshes every page in both languages', async () => {
  const paths: [string, string | undefined][] = [];
  const tags: string[] = [];
  const applied: [string, string | undefined][] = [];
  const actions = loadServerModule<typeof import('./admin-content')>('src/app/actions/admin-content.ts', {
    'next/cache': {
      updateTag: (tag: string) => { tags.push(tag); },
      revalidatePath: (path: string, type?: string) => { paths.push([path, type]); },
    },
    '@/app/lib/prisma': { $transaction: async (run: (client: object) => Promise<unknown>) => run({}) },
    '@/app/lib/session': { verifySession: async () => ({ userId: 'admin-1', role: 'ADMIN' }) },
    '@/app/services/content/drafts': {
      publishDraft: async (db: object, _type: string, _id: string, _admin: string, options: { applyShared?: (db: object, shared: { price?: string }) => Promise<void> }) => {
        await options.applyShared?.(db, { price: '40.00' });
      },
      getEditorState: async () => ({ revision: 3 }),
      ContentError: class extends Error {},
    },
    '@/app/services/pricing/service-price': {
      applyServicePrice: async (_db: object, serviceId: string, price: string | undefined) => { applied.push([serviceId, price]); },
      ServicePriceError: class extends Error {},
    },
    '@/app/services/blog-service': { BLOG_POSTS_TAG: 'blog-posts' },
  });
  const result = await actions.publishContentAction('SERVICE', 'cut');
  assert.equal(result.ok, true);
  assert.deepEqual(applied, [['cut', '40.00']], 'the price goes live with the text, inside the publish transaction');
  assert.ok(paths.some(([path, type]) => path === '/' && type === 'layout'), 'every page under the root layout, both locales');
  assert.ok(paths.some(([path]) => path === '/sitemap.xml'));
  // The Data Cache entries a page with prices also reads (offers banner, settings).
  assert.ok(tags.includes('active-offers'));
  assert.ok(tags.includes('site-settings'));
});

test('a refused price (a composite priced on its own) refreshes nothing', async () => {
  const paths: string[] = [];
  class ServicePriceError extends Error {}
  const actions = loadServerModule<typeof import('./admin-content')>('src/app/actions/admin-content.ts', {
    'next/cache': { updateTag: () => undefined, revalidatePath: (path: string) => { paths.push(path); } },
    '@/app/lib/prisma': { $transaction: async (run: (client: object) => Promise<unknown>) => run({}) },
    '@/app/lib/session': { verifySession: async () => ({ userId: 'admin-1', role: 'ADMIN' }) },
    '@/app/services/content/drafts': {
      publishDraft: async (db: object, _type: string, _id: string, _admin: string, options: { applyShared?: (db: object, shared: { price?: string }) => Promise<void> }) => {
        await options.applyShared?.(db, { price: '150.00' });
      },
      getEditorState: async () => ({ revision: 3 }),
      ContentError: class extends Error {},
    },
    '@/app/services/pricing/service-price': {
      applyServicePrice: async () => { throw new ServicePriceError('PRICE_COMPOSITE'); },
      ServicePriceError,
    },
    '@/app/services/blog-service': { BLOG_POSTS_TAG: 'blog-posts' },
  });
  const result = await actions.publishContentAction('SERVICE', 'colour-extra-long');
  assert.equal(result.ok, false);
  assert.deepEqual(paths, []);
});
