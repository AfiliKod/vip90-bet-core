/** Pure catalog helpers: search, filter, availability, pagination. */

export const DEFAULT_PAGE_SIZE = 12;

/** Lower-case, accent-free, trimmed — "Bacará" matches "bacara". */
export function normalizeSearch(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function filterCatalog(items, { query = '', category = 'all', getTitle = i => i.slug } = {}) {
  const q = normalizeSearch(query);
  return items.filter(i => {
    if (category && category !== 'all' && i.category !== category) return false;
    if (!q) return true;
    return normalizeSearch(getTitle(i)).includes(q) || normalizeSearch(i.slug).includes(q);
  });
}

export function countByCategory(items, categories) {
  const counts = { all: items.length };
  for (const c of categories) counts[c] = 0;
  for (const i of items) if (counts[i.category] !== undefined) counts[i.category] += 1;
  return counts;
}

/** Clamps the page into range; an empty list still has one (empty) page. */
export function paginate(items, page = 1, pageSize = DEFAULT_PAGE_SIZE) {
  const size = Math.max(1, Math.floor(pageSize) || DEFAULT_PAGE_SIZE);
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, Math.floor(Number(page)) || 1), pageCount);
  const start = (current - 1) * size;
  return { items: items.slice(start, start + size), page: current, pageCount, total: items.length };
}

/**
 * Availability of one item from the module map of GET /api/modules.
 *  - 'available'   module reported available === true
 *  - 'unavailable' module reported false (disabled, unlicensed or not installed)
 *  - 'unknown'     modules not loaded / module absent from the answer
 * Unknown is shown as not playable: the UI never promises access it cannot verify.
 */
export function availabilityOf(item, modules) {
  if (!modules || typeof modules !== 'object') return 'unknown';
  const v = modules[item.moduleId];
  if (v === true) return 'available';
  if (v === false) return 'unavailable';
  return 'unknown';
}

/** Reads page/category/query from URLSearchParams, rejecting junk. */
export function readCatalogParams(searchParams, categories) {
  const cat = searchParams.get('cat');
  const page = Number.parseInt(searchParams.get('page') || '1', 10);
  return {
    query: (searchParams.get('q') || '').slice(0, 80),
    category: categories.includes(cat) ? cat : 'all',
    page: Number.isFinite(page) && page > 0 ? page : 1,
  };
}
