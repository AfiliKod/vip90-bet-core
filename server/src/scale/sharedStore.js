/**
 * Shared short-lived state for running more than one app server (docs/product/02-yapilandirma.md,
 * "Several app servers").
 *
 * Some state must be the same on every instance behind the load balancer: an OAuth state issued by one
 * instance is checked by whichever instance receives the callback, a rate-limit counter must count every
 * instance's hits, a product module's per-session lock must hold across instances. That state goes
 * through this small interface (CORE owns it; product modules reach it through their bridge, never the
 * reverse):
 *
 *   get(key)                       → string | null
 *   set(key, value, { ttlMs, nx }) → boolean   (nx: only when absent; false when it was present)
 *   del(key)
 *   take(key)                      → string | null   (atomic get + delete: single-use values)
 *   takeIf(key, expected)          → boolean         (atomic compare-and-delete)
 *   incr(key, { ttlMs })           → { count, resetAt }  (fixed window: the TTL starts at the first hit;
 *                                                         resetAt is epoch ms, null without a TTL)
 *   decr(key)                      → number          (never below 0; 0 when the key is gone)
 *   withLock(name, fn, { ttlMs, waitMs }) → fn()'s result, one holder per name at a time
 *   publish(channel, message) / subscribe(channel, handler) → unsubscribe()
 *   close()
 *
 * Two implementations:
 * - `createMemoryStore()` — this process only. The default (no `REDIS_URL`): exactly the behaviour the
 *   in-process `Map`s had before, so a single-instance install changes nothing.
 * - `createRedisStore()` — every instance that shares the Redis (`REDIS_URL`). Keys are prefixed
 *   (`REDIS_KEY_PREFIX`, default `vip90:`); single-use and compare operations are Lua scripts, so two
 *   instances can never both take the same nonce. A lock is `SET NX PX` with a random token, renewed
 *   while `fn` runs and released only by its holder.
 *
 * Values are strings; callers JSON-encode objects. Nothing here may hold a secret that outlives its TTL.
 *
 * Tenancy: the store itself is not tenant-aware. A caller whose value belongs to one operator either puts
 * the tenant in the key or stores it in the value and checks it on use (OAuth state does the latter:
 * `services/socialAuth.js`); keys built from random ids (2FA challenge `jti`, lock names that carry a
 * tenant-unique id) need neither.
 */
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';

export const DEFAULT_LOCK_TTL_MS = 30_000;
export const DEFAULT_LOCK_WAIT_MS = 30_000;
const LOCK_RETRY_MIN_MS = 20;
const LOCK_RETRY_MAX_MS = 250;
const SWEEP_EVERY_MS = 60_000;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The error `withLock` throws when the lock could not be taken within `waitMs` (HTTP 503). */
export function lockTimeoutError(name, waitMs) {
  return Object.assign(new Error(`lock "${name}" not acquired within ${waitMs} ms`), { status: 503, code: 'LOCK_TIMEOUT' });
}

/**
 * One FIFO promise chain per name, in this process: `fn` runs after every earlier `fn` for the same name
 * has settled (resolved or rejected): the in-process lock a single server needs, and the local queue in
 * front of the Redis lock.
 */
export function createLocalChains() {
  const tails = new Map();
  return {
    run(name, fn) {
      const previous = tails.get(name) || Promise.resolve();
      const run = previous.then(fn, fn);
      const tail = run.then(() => {}, () => {});
      tails.set(name, tail);
      tail.then(() => { if (tails.get(name) === tail) tails.delete(name); });
      return run;
    },
    get size() { return tails.size; },
  };
}

// ── in-memory (single instance) ────────────────────────────────────────────────

/**
 * @param {object} [opts]
 * @param {() => number} [opts.now] epoch ms (tests move the clock)
 */
export function createMemoryStore({ now = Date.now } = {}) {
  const data = new Map(); // key → { value: string, expiresAt: number|null }
  const chains = createLocalChains();
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  let sweptAt = now();

  function live(key) {
    const e = data.get(key);
    if (!e) return null;
    if (e.expiresAt != null && e.expiresAt <= now()) { data.delete(key); return null; }
    return e;
  }
  // Expired keys nobody reads again are dropped now and then, so the map does not grow without bound.
  function sweep() {
    const t = now();
    if (t - sweptAt < SWEEP_EVERY_MS) return;
    sweptAt = t;
    for (const [k, e] of data) if (e.expiresAt != null && e.expiresAt <= t) data.delete(k);
  }
  const expiry = (ttlMs) => (ttlMs ? now() + Number(ttlMs) : null);

  return {
    kind: 'memory',
    async get(key) { return live(key)?.value ?? null; },
    async set(key, value, { ttlMs, nx = false } = {}) {
      sweep();
      if (nx && live(key)) return false;
      data.set(key, { value: String(value), expiresAt: expiry(ttlMs) });
      return true;
    },
    async del(key) { data.delete(key); },
    async take(key) {
      const e = live(key);
      data.delete(key);
      return e ? e.value : null;
    },
    async takeIf(key, expected) {
      const e = live(key);
      if (!e || e.value !== String(expected)) return false;
      data.delete(key);
      return true;
    },
    async incr(key, { ttlMs } = {}) {
      sweep();
      const e = live(key);
      if (!e) {
        const expiresAt = expiry(ttlMs);
        data.set(key, { value: '1', expiresAt });
        return { count: 1, resetAt: expiresAt };
      }
      const count = Number(e.value) + 1;
      e.value = String(count);
      return { count, resetAt: e.expiresAt };
    },
    async decr(key) {
      const e = live(key);
      if (!e) return 0;
      const count = Math.max(0, Number(e.value) - 1);
      e.value = String(count);
      return count;
    },
    /** In one process the FIFO chain is the whole lock; `ttlMs` / `waitMs` do not apply. */
    withLock(name, fn) { return chains.run(name, fn); },
    async publish(channel, message) {
      // Delivered asynchronously, like Redis, so a publisher never runs its own handler re-entrantly.
      setImmediate(() => bus.emit(channel, String(message)));
      return 1;
    },
    async subscribe(channel, handler) {
      const h = (message) => { try { handler(message); } catch { /* a subscriber must not break the bus */ } };
      bus.on(channel, h);
      return async () => { bus.off(channel, h); };
    },
    async close() { data.clear(); bus.removeAllListeners(); },
    /** Tests only. */
    _size() { return data.size; },
  };
}

// ── Redis (every instance) ─────────────────────────────────────────────────────

const LUA_TAKE = "local v = redis.call('GET', KEYS[1]) if v then redis.call('DEL', KEYS[1]) end return v";
const LUA_TAKE_IF = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";
const LUA_INCR = "local c = redis.call('INCR', KEYS[1]) "
  + "if c == 1 and tonumber(ARGV[1]) > 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end "
  + "return {c, redis.call('PTTL', KEYS[1])}";
const LUA_DECR = "if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end "
  + "local c = redis.call('DECR', KEYS[1]) if c < 0 then redis.call('INCR', KEYS[1]) c = 0 end return c";
const LUA_EXTEND = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end return 0";
/** The Lua scripts, exported for the tests' fake Redis. */
export const REDIS_SCRIPTS = Object.freeze({
  take: LUA_TAKE, takeIf: LUA_TAKE_IF, incr: LUA_INCR, decr: LUA_DECR, extend: LUA_EXTEND,
});

/**
 * @param {object} opts
 * @param {object} opts.client  a connected node-redis client (commands go through `sendCommand`)
 * @param {object} [opts.subscriber]  a connected client in subscriber mode (`client.duplicate()`); without it
 *   `subscribe` throws
 * @param {string} [opts.prefix]  key and channel prefix
 * @param {number} [opts.lockTtlMs]  default lock lifetime (renewed every third of it while `fn` runs)
 * @param {number} [opts.lockWaitMs]  default time to wait for a busy lock
 * @param {{ warn: Function }} [opts.logger]
 * @param {() => number} [opts.now]  epoch ms (for `incr`'s resetAt; tests)
 */
export function createRedisStore({
  client, subscriber = null, prefix = 'vip90:', lockTtlMs = DEFAULT_LOCK_TTL_MS, lockWaitMs = DEFAULT_LOCK_WAIT_MS, logger = console,
  now = Date.now,
}) {
  if (!client || typeof client.sendCommand !== 'function') throw new Error('createRedisStore requires a node-redis client');
  const k = (key) => `${prefix}${key}`;
  const cmd = (args) => client.sendCommand(args.map(String));
  const evalScript = (script, keys, args = []) => cmd(['EVAL', script, keys.length, ...keys, ...args]);
  // Same-process callers queue locally first, so only one of them polls Redis for a busy lock.
  const chains = createLocalChains();

  async function acquire(name, token, ttlMs, waitMs) {
    const deadline = Date.now() + waitMs;
    let delay = LOCK_RETRY_MIN_MS;
    for (;;) {
      const ok = await cmd(['SET', k(`lock:${name}`), token, 'PX', ttlMs, 'NX']);
      if (ok === 'OK') return;
      if (Date.now() + delay > deadline) throw lockTimeoutError(name, waitMs);
      await sleep(delay);
      delay = Math.min(delay * 2, LOCK_RETRY_MAX_MS);
    }
  }

  return {
    kind: 'redis',
    async get(key) { return (await cmd(['GET', k(key)])) ?? null; },
    async set(key, value, { ttlMs, nx = false } = {}) {
      const args = ['SET', k(key), String(value)];
      if (ttlMs) args.push('PX', Number(ttlMs));
      if (nx) args.push('NX');
      return (await cmd(args)) === 'OK';
    },
    async del(key) { await cmd(['DEL', k(key)]); },
    async take(key) { return (await evalScript(LUA_TAKE, [k(key)])) ?? null; },
    async takeIf(key, expected) { return Number(await evalScript(LUA_TAKE_IF, [k(key)], [String(expected)])) === 1; },
    async incr(key, { ttlMs } = {}) {
      const [count, pttl] = await evalScript(LUA_INCR, [k(key)], [Number(ttlMs) || 0]);
      return { count: Number(count), resetAt: Number(pttl) > 0 ? now() + Number(pttl) : null };
    },
    async decr(key) { return Number(await evalScript(LUA_DECR, [k(key)])); },
    /**
     * Cross-instance lock: `SET lock:<name> <token> PX ttl NX`, retried with backoff for `waitMs`
     * (then `LOCK_TIMEOUT`, 503). Renewed every `ttlMs / 3` while `fn` runs; released only when the
     * token still matches. A lock that expires under a stuck holder is logged; the data it protects must
     * still guard itself (conditional writes), the lock only makes conflicts rare.
     */
    withLock(name, fn, { ttlMs = lockTtlMs, waitMs = lockWaitMs } = {}) {
      return chains.run(name, async () => {
        const token = randomBytes(16).toString('hex');
        await acquire(name, token, ttlMs, waitMs);
        const renew = setInterval(() => {
          evalScript(LUA_EXTEND, [k(`lock:${name}`)], [token, ttlMs])
            .then((r) => { if (Number(r) !== 1) logger.warn(`[shared-store] lock "${name}" expired while held (held longer than ${ttlMs} ms?)`); })
            .catch((e) => logger.warn(`[shared-store] lock "${name}" renewal failed: ${e?.message || e}`));
        }, Math.max(Math.floor(ttlMs / 3), 100));
        renew.unref?.();
        try {
          return await fn();
        } finally {
          clearInterval(renew);
          await evalScript(LUA_TAKE_IF, [k(`lock:${name}`)], [token])
            .catch((e) => logger.warn(`[shared-store] lock "${name}" release failed (expires by itself): ${e?.message || e}`));
        }
      });
    },
    async publish(channel, message) { return Number(await cmd(['PUBLISH', k(channel), String(message)])); },
    async subscribe(channel, handler) {
      if (!subscriber) throw new Error('createRedisStore: subscribe needs a subscriber client');
      const listener = (message) => { try { handler(message); } catch { /* a subscriber must not break the bus */ } };
      await subscriber.subscribe(k(channel), listener);
      return async () => { await subscriber.unsubscribe(k(channel), listener); };
    },
    async close() {
      await Promise.allSettled([client.quit?.(), subscriber?.quit?.()]);
    },
  };
}

// ── the process-wide store ─────────────────────────────────────────────────────

/** `redis` when `REDIS_URL` is set, otherwise `memory`. */
export function sharedStoreKind(env = process.env) {
  return env.REDIS_URL && String(env.REDIS_URL).trim() ? 'redis' : 'memory';
}

/**
 * A store whose operations wait for `ready` (a promise of the real store). Lets modules take the store
 * at import time while the Redis connection is still being made at boot.
 */
export function createDeferredStore(ready, kind = 'redis') {
  const call = (method) => async (...args) => (await ready)[method](...args);
  return {
    kind,
    get: call('get'), set: call('set'), del: call('del'), take: call('take'), takeIf: call('takeIf'),
    incr: call('incr'), decr: call('decr'), publish: call('publish'), subscribe: call('subscribe'),
    withLock: (...args) => ready.then((s) => s.withLock(...args)),
    close: async () => (await ready.catch(() => null))?.close(),
  };
}

let current = null;
let readyPromise = null;

/**
 * The process-wide store: memory unless `REDIS_URL` is set. With Redis, the first call starts the
 * connection (`scale/redis.js`); `connectSharedStore()` at boot waits for it and fails the boot when
 * Redis cannot be reached, so an instance never runs on a private copy of state that must be shared.
 */
export function getSharedStore() {
  if (current) return current;
  if (sharedStoreKind() === 'memory') {
    current = createMemoryStore();
    readyPromise = Promise.resolve(current);
    return current;
  }
  readyPromise = (async () => {
    const { connectRedis, redisKeyPrefix } = await import('./redis.js');
    const client = await connectRedis({ role: 'store' });
    const subscriber = await connectRedis({ role: 'store-sub', from: client });
    return createRedisStore({ client, subscriber, prefix: redisKeyPrefix() });
  })();
  // An early caller's failure must not be an unhandled rejection; `connectSharedStore()` reports it.
  readyPromise.catch(() => {});
  current = createDeferredStore(readyPromise, 'redis');
  return current;
}

/** Boot: resolves once the store is usable (immediately for memory); rejects when Redis is unreachable. */
export async function connectSharedStore() {
  getSharedStore();
  await readyPromise;
  return current;
}

export async function closeSharedStore() {
  const s = current;
  current = null;
  readyPromise = null;
  if (s) await s.close().catch(() => {});
}

/** Tests only: use `store` as the process-wide store (null resets to the default on the next call). */
export function setSharedStoreForTests(store) {
  current = store;
  readyPromise = store ? Promise.resolve(store) : null;
}
