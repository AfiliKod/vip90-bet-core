/**
 * An `express-rate-limit` (v7) store over the shared store (scale/sharedStore.js), so every app server
 * counts the same hits: with three instances behind the load balancer a "5 logins per 15 minutes" limit
 * stays 5, not 15. Used only when `REDIS_URL` is set (middleware/rateLimit.js); without it the limiters
 * keep express-rate-limit's own in-process MemoryStore, unchanged.
 *
 * The counter key is the limiter's own key, exactly as the in-process store counts it
 * (middleware/rateLimit.js `buildLimiter`): in multi mode `t:<tenantId>|<ip>` for a tenant-scoped limiter
 * plus the per-IP ceiling under `<name>-ip-ceiling`; the IP in single mode. Only the store moves; what is
 * counted does not change.
 *
 * Fixed window per key: the first hit starts the window (`incr` with the window as TTL).
 * One instance per limiter (express-rate-limit refuses a store shared by two limiters); `name` keeps
 * the limiters' counters apart.
 */
import { getSharedStore } from './sharedStore.js';

export class SharedRateLimitStore {
  /**
   * @param {object} opts
   * @param {string} opts.name  the limiter's name (key prefix `rl:<name>:`)
   * @param {() => object} [opts.store]  the shared store (default: the process-wide one)
   */
  constructor({ name, store = getSharedStore } = {}) {
    if (!name) throw new Error('SharedRateLimitStore requires a name');
    this.prefix = `rl:${name}:`;
    this.getStore = store;
    this.windowMs = 60_000;
    // The counts are shared between processes: express-rate-limit must not assume they are local.
    this.localKeys = false;
  }

  init(options) {
    if (options?.windowMs) this.windowMs = options.windowMs;
  }

  async get(key) {
    const raw = await this.getStore().get(this.prefix + key);
    return raw == null ? undefined : { totalHits: Number(raw), resetTime: undefined };
  }

  async increment(key) {
    const { count, resetAt } = await this.getStore().incr(this.prefix + key, { ttlMs: this.windowMs });
    return { totalHits: count, resetTime: resetAt ? new Date(resetAt) : new Date(Date.now() + this.windowMs) };
  }

  async decrement(key) {
    await this.getStore().decr(this.prefix + key);
  }

  async resetKey(key) {
    await this.getStore().del(this.prefix + key);
  }
}
