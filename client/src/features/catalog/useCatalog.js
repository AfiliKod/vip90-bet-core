import { useEffect, useState } from 'react';
import { useAsync } from '../useAsync.js';

/**
 * Catalog page data. A new query/category/page aborts the request in flight
 * (useAsync), so results always match the latest input. `reloadKey` retries.
 * While loading, `data` falls back to the previous result to avoid jumps.
 */
export function useCatalogList(adapter, { query, category, page, pageSize, getTitle }, reloadKey = 0) {
  const key = JSON.stringify([adapter.source, query, category, page, pageSize, reloadKey]);
  const { status, data, error, previous } = useAsync(key, signal => adapter.list({ query, category, page, pageSize, getTitle, signal }));
  return { status, data: data ?? (status === 'loading' ? previous : undefined), error };
}

/** Debounced copy of a value (search input → query). */
export function useDebouncedValue(value, delay = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return debounced;
}
