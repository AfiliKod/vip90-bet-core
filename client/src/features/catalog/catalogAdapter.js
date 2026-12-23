/**
 * DEMO catalog adapter (isolated, see catalogFixtures.js).
 *
 * Same shape a real HTTP adapter would have — `list()` and `get()` return
 * promises and honour an AbortSignal — so swapping in a backend later only
 * replaces this file. Latency is fixed (deterministic) to exercise loading
 * states; set it to 0 in tests.
 */
import { CATALOG_FIXTURES, CATALOG_CATEGORIES } from './catalogFixtures.js';
import { filterCatalog, paginate, countByCategory, DEFAULT_PAGE_SIZE } from './catalogQuery.js';

function abortError() {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    if (!ms) { resolve(); return; }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(abortError()); }, { once: true });
  });
}

export function createDemoCatalogAdapter({ fixtures = CATALOG_FIXTURES, categories = CATALOG_CATEGORIES, latencyMs = 180 } = {}) {
  return {
    source: 'demo-fixture',
    categories,
    async list({ query = '', category = 'all', page = 1, pageSize = DEFAULT_PAGE_SIZE, getTitle, signal } = {}) {
      await wait(latencyMs, signal);
      const matching = filterCatalog(fixtures, { query, category: 'all', getTitle });
      const filtered = category === 'all' ? matching : matching.filter(i => i.category === category);
      return { ...paginate(filtered, page, pageSize), counts: countByCategory(matching, categories) };
    },
    async get(slug, { signal } = {}) {
      await wait(latencyMs, signal);
      return fixtures.find(i => i.slug === slug) || null;
    },
    related(item, limit = 4) {
      if (!item) return [];
      return fixtures.filter(i => i.category === item.category && i.slug !== item.slug).slice(0, limit);
    },
  };
}

export const catalogAdapter = createDemoCatalogAdapter();
