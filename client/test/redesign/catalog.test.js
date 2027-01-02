// Catalog: query helpers and the isolated demo adapter.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG_FIXTURES, CATALOG_CATEGORIES, CATEGORY_ICONS } from '../../src/features/catalog/catalogFixtures.js';
import { normalizeSearch, filterCatalog, countByCategory, paginate, availabilityOf, readCatalogParams } from '../../src/features/catalog/catalogQuery.js';
import { createDemoCatalogAdapter } from '../../src/features/catalog/catalogAdapter.js';

describe('fixtures are honest demo data', () => {
  test('marked as fixtures, no URLs, no images, no availability claims', () => {
    for (const i of CATALOG_FIXTURES) {
      assert.equal(i.source, 'demo-fixture');
      assert.match(i.route, /^\/games\/[a-z0-9-]+$/);
      assert.ok(CATALOG_CATEGORIES.includes(i.category));
      const json = JSON.stringify(i);
      assert.ok(!/https?:|\.png|\.jpe?g|\.webp|available|rtp|jackpot|winner/i.test(json), json);
    }
    assert.equal(new Set(CATALOG_FIXTURES.map(i => i.slug)).size, CATALOG_FIXTURES.length);
    for (const c of CATALOG_CATEGORIES) assert.ok(CATEGORY_ICONS[c]);
  });
});

describe('catalog query', () => {
  const title = i => ({ baccarat: 'Bacará', dice: 'Dados' }[i.slug] || i.slug);
  test('search ignores case and accents', () => {
    assert.equal(normalizeSearch('  BaCaRÁ  Ok '), 'bacara ok');
    assert.deepEqual(filterCatalog(CATALOG_FIXTURES, { query: 'bacara', getTitle: title }).map(i => i.slug), ['baccarat']);
  });
  test('category filter and counts', () => {
    const inst = filterCatalog(CATALOG_FIXTURES, { category: 'instant' });
    assert.ok(inst.length > 0 && inst.every(i => i.category === 'instant'));
    const counts = countByCategory(CATALOG_FIXTURES, CATALOG_CATEGORIES);
    assert.equal(counts.all, CATALOG_FIXTURES.length);
    assert.equal(CATALOG_CATEGORIES.reduce((s, c) => s + counts[c], 0), counts.all);
  });
  test('pagination clamps', () => {
    const list = Array.from({ length: 25 }, (_, i) => i);
    assert.deepEqual(paginate(list, 3, 10), { items: [20, 21, 22, 23, 24], page: 3, pageCount: 3, total: 25 });
    assert.equal(paginate(list, 99, 10).page, 3);
    assert.equal(paginate(list, -1, 10).page, 1);
    assert.deepEqual(paginate([], 1, 10), { items: [], page: 1, pageCount: 1, total: 0 });
  });
  test('availability comes only from the module map', () => {
    const it = CATALOG_FIXTURES[0];
    assert.equal(availabilityOf(it, null), 'unknown');
    assert.equal(availabilityOf(it, {}), 'unknown');
    assert.equal(availabilityOf(it, { 'inhouse-games': false }), 'unavailable');
    assert.equal(availabilityOf(it, { 'inhouse-games': true }), 'available');
  });
  test('URL params are validated', () => {
    const p = readCatalogParams(new URLSearchParams('q=x&cat=bogus&page=-4'), CATALOG_CATEGORIES);
    assert.deepEqual(p, { query: 'x', category: 'all', page: 1 });
    assert.equal(readCatalogParams(new URLSearchParams(`q=${'a'.repeat(200)}`), CATALOG_CATEGORIES).query.length, 80);
    assert.equal(readCatalogParams(new URLSearchParams('cat=table&page=2'), CATALOG_CATEGORIES).category, 'table');
  });
});

describe('demo adapter', () => {
  const adapter = createDemoCatalogAdapter({ latencyMs: 0 });
  test('list returns a page plus counts over the search result', async () => {
    const r = await adapter.list({ category: 'instant', pageSize: 2 });
    assert.equal(r.items.length, 2);
    assert.equal(r.counts.all, CATALOG_FIXTURES.length);
    assert.equal(r.total, r.counts.instant);
  });
  test('get and related', async () => {
    assert.equal((await adapter.get('dice')).slug, 'dice');
    assert.equal(await adapter.get('nope'), null);
    const rel = adapter.related(CATALOG_FIXTURES[0]);
    assert.ok(rel.every(i => i.category === CATALOG_FIXTURES[0].category && i.slug !== CATALOG_FIXTURES[0].slug));
    assert.deepEqual(adapter.related(null), []);
  });
  test('honours AbortSignal (already aborted and mid-flight)', async () => {
    const slow = createDemoCatalogAdapter({ latencyMs: 50 });
    const c1 = new AbortController(); c1.abort();
    await assert.rejects(slow.list({ signal: c1.signal }), { name: 'AbortError' });
    const c2 = new AbortController();
    const p = slow.get('dice', { signal: c2.signal });
    c2.abort();
    await assert.rejects(p, { name: 'AbortError' });
  });
  test('deterministic order', async () => {
    const a = await adapter.list({ pageSize: 50 }); const b = await adapter.list({ pageSize: 50 });
    assert.deepEqual(a.items.map(i => i.slug), b.items.map(i => i.slug));
  });
});
