/**
 * A small TTL cache for screening results (pure, no dependencies).
 *
 * Entries expire `ttlSeconds` after they were stored; at most `max` entries are kept, the oldest
 * inserted dropped first. Errors are never cached by the caller, so a provider outage is retried
 * on the next call.
 */
export function createTtlCache({ ttlSeconds, max, now = () => Date.now() }) {
  if (!(ttlSeconds > 0) || !(max > 0)) throw new Error('createTtlCache needs a positive ttlSeconds and max');
  const entries = new Map();
  return {
    get(key) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (hit.expiresAt <= now()) {
        entries.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { value, expiresAt: now() + ttlSeconds * 1000 });
      while (entries.size > max) entries.delete(entries.keys().next().value);
    },
    delete(key) { entries.delete(key); },
    clear() { entries.clear(); },
    get size() { return entries.size; },
  };
}
