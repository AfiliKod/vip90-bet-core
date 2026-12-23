/**
 * Leader leases in MongoDB: across server processes only the holder of a lease runs the work it guards.
 * One algorithm for the platform (the platform schedulers, `server.js`) and for product modules (the NC
 * module's job sets and its tx dispatcher build on it through their bridge):
 *
 * - **Acquire**: one conditional pipeline update takes the lease when it is missing, lapsed
 *   (`expiresAt <= $$NOW`, the database clock) or already this process's, and bumps `epoch` (the fencing
 *   token). `expiresAt` is `$$NOW + ttlMs`: the database clock, never this host's.
 * - **Renew** every `renewMs` (the caller's tick): `{ holder, epoch }` must still match. A renewal that
 *   matches nothing (the epoch moved: another process took it) loses the lease at once.
 * - **Deadline:** the holder measures, on its own monotonic clock, the time since the last renewal that
 *   succeeded (counted from when that request was SENT, so it never overestimates the time left). Once
 *   `ttlMs - marginMs` has passed without a successful renewal (database unreachable, a renewal that hangs)
 *   the lease is lost locally, at least `marginMs` before it can lapse in the database and another process
 *   can take it. Only elapsed time is measured locally: clock skew between hosts plays no part.
 * - **Fence** (`fence(epoch)`): before an external write the work checks it still leads with the epoch it
 *   was started under: local state first (no I/O after a loss), then the lease document (holder, epoch, and
 *   at least `marginMs` left on the database clock). Otherwise it throws the lost-lease error.
 * - **Release** on a clean stop: `expiresAt` set to `$$NOW` (only for this holder and epoch), so a standby
 *   takes over on its next tick instead of waiting for the TTL, and an orphan check counts from the release.
 *
 * Every lease call is bounded by `ttlMs - marginMs`: a call left hanging by a partition rejects instead of
 * holding the caller past its deadline.
 *
 * The collection is passed in (`Model.collection`, native driver: pipeline updates with `$$NOW`). `scope` adds
 * fixed fields to every filter and to the upserted document, so a tenant-scoped lease collection keeps its
 * `tenantId` (the tenant plugin does not see native calls). The platform's own leases live in `JobLease`
 * (`models/JobLease.js`, a platform collection, no tenant).
 *
 * `createLeasedRunner` drives one lease for work that has a start and a stop (it ticks, starts the work on
 * acquisition, stops it on a loss); `createLeaseOrphanCheck` alerts when a lease has had no holder for a while, over
 * the namespaces registered with `registerLeaseNamespace` (`platform:` and the product modules' own).
 */
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

export const LEASE_LOST = 'JOB_LEASE_LOST';
export const LEASE_DEFAULTS = Object.freeze({ ttlMs: 30_000, renewMs: 5_000, marginMs: 10_000 });

/** This process's holder id (host, pid, random suffix: a restarted pid is a new holder). */
export const PROCESS_HOLDER_ID = `${os.hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;

const positiveInt = (v) => {
  const n = Number(String(v ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * Lease timing from `<prefix>_TTL_MS` / `<prefix>_RENEW_MS` / `<prefix>_MARGIN_MS` (and explicit overrides).
 * Invalid combinations fall back to the defaults: `renewMs < ttlMs - marginMs`, `marginMs < ttlMs`.
 * @param {NodeJS.ProcessEnv|object} [env]
 * @param {{ ttlMs?: number, renewMs?: number, marginMs?: number }} [overrides]
 * @param {{ prefix?: string, defaults?: { ttlMs: number, renewMs: number, marginMs: number } }} [opts]
 * @returns {{ ttlMs: number, renewMs: number, marginMs: number, error: string|null }}
 */
export function leaseSettings(env = {}, overrides = {}, { prefix = 'JOB_LEASE', defaults = LEASE_DEFAULTS } = {}) {
  const pick = (key, suffix) => positiveInt(overrides[key]) ?? positiveInt(env[`${prefix}_${suffix}`]) ?? defaults[key];
  const s = { ttlMs: pick('ttlMs', 'TTL_MS'), renewMs: pick('renewMs', 'RENEW_MS'), marginMs: pick('marginMs', 'MARGIN_MS') };
  if (s.marginMs >= s.ttlMs || s.renewMs >= s.ttlMs - s.marginMs) {
    return {
      ...defaults,
      error: `job lease settings ignored (ttl ${s.ttlMs} ms, renew ${s.renewMs} ms, margin ${s.marginMs} ms): `
        + 'renew must be below ttl - margin; defaults used',
    };
  }
  return { ...s, error: null };
}

export const leaseLostError = (key, why, code = LEASE_LOST) => Object.assign(new Error(`lease ${key}: ${why}`), { code });

/** A lease call that does not answer within `ms` (a partition can leave a call hanging) rejects. */
function bounded(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * @param {object} opts
 * @param {string} opts.key — the lease's `_id`
 * @param {object} opts.collection — a native driver collection (`Model.collection`)
 * @param {object} [opts.scope] — fixed fields added to every filter and to the upserted document (e.g. `{ tenantId }`)
 * @param {string} [opts.processId] — this process's holder id (default `PROCESS_HOLDER_ID`)
 * @param {number} opts.ttlMs @param {number} opts.marginMs @param {number} [opts.renewMs] (informational)
 * @param {(why: string) => void} [opts.onLost] — called once per loss, synchronously
 * @param {() => number} [opts.monotonic] — ms, default `performance.now`
 * @param {(key: string, why: string) => Error} [opts.lostError] — the error `fence` throws (default code `JOB_LEASE_LOST`)
 */
export function createDbLease({
  key, collection, scope = {}, processId = PROCESS_HOLDER_ID, ttlMs, marginMs,
  onLost = () => {}, monotonic = () => performance.now(), lostError = (k, why) => leaseLostError(k, why),
}) {
  if (!key) throw new Error('createDbLease requires a key');
  if (!collection) throw new Error('createDbLease requires a collection');
  if (!(ttlMs > 0) || !(marginMs >= 0) || !(marginMs < ttlMs)) throw new Error('createDbLease: ttlMs must be greater than marginMs');
  const scopeEntries = Object.entries(scope).filter(([, v]) => v != null);
  const filter = (extra = {}) => ({ _id: key, ...Object.fromEntries(scopeEntries), ...extra });
  const scopeSet = Object.fromEntries(scopeEntries.map(([k, v]) => [k, { $literal: v }]));
  let held = null; // { epoch, okAt } while this process holds the lease
  let last = null; // { holder, epoch } as last read
  let renewing = false;
  // No lease call may outlive the deadline: a hanging call must not hold the caller (or a renewal slot) up.
  const opMs = ttlMs - marginMs;

  function lose(why) {
    if (!held) return;
    held = null;
    try { onLost(why); } catch { /* the caller logs */ }
  }

  /** Takes the lease when free, lapsed or already this process's (new epoch). @returns {Promise<boolean>} */
  async function acquire() {
    try {
      return await acquireOnce();
    } catch (e) {
      // Two processes creating the missing document at once: one upsert wins, the other reads it again.
      if (e?.code === 11000) return acquireOnce();
      throw e;
    }
  }

  async function acquireOnce() {
    if (held) return true;
    const sentAt = monotonic();
    const take = { $or: [{ $eq: [{ $type: '$expiresAt' }, 'missing'] }, { $lte: ['$expiresAt', '$$NOW'] }, { $eq: ['$holder', processId] }] };
    const doc = await bounded(collection.findOneAndUpdate(filter(), [
      { $set: { _take: take, ...scopeSet } },
      { $set: {
        holder: { $cond: ['$_take', processId, '$holder'] },
        expiresAt: { $cond: ['$_take', { $add: ['$$NOW', ttlMs] }, '$expiresAt'] },
        epoch: { $cond: ['$_take', { $add: [{ $ifNull: ['$epoch', 0] }, 1] }, '$epoch'] },
      } },
      { $unset: '_take' },
    ], { upsert: true, returnDocument: 'after' }), opMs, 'lease acquisition');
    // Driver 6 returns the document; older drivers wrap it in `{ value }`.
    const row = doc && 'value' in doc && !('holder' in doc) ? doc.value : doc;
    if (row) last = { holder: row.holder, epoch: row.epoch };
    if (!row || row.holder !== processId) return false;
    if (held) return true;
    held = { epoch: row.epoch, okAt: sentAt };
    return true;
  }

  /** Too long since the last renewal that succeeded: lost locally (before the lease could lapse in the database). */
  function check() {
    if (held && monotonic() - held.okAt >= ttlMs - marginMs) {
      lose(`no successful renewal for ${Math.round(monotonic() - held.okAt)} ms (ttl ${ttlMs} ms, margin ${marginMs} ms)`);
    }
    return held != null;
  }

  async function renew() {
    if (!check() || renewing) return;
    const mine = held;
    renewing = true;
    const sentAt = monotonic();
    try {
      const r = await bounded(collection.updateOne(filter({ holder: processId, epoch: mine.epoch }),
        [{ $set: { expiresAt: { $add: ['$$NOW', ttlMs] } } }]), opMs, 'lease renewal');
      if (held !== mine) return;
      if (r.matchedCount === 1) { mine.okAt = Math.max(mine.okAt, sentAt); return; }
      lose(`the lease was taken over (epoch ${mine.epoch} moved)`);
    } catch {
      check(); // the deadline decides; a single failed renewal is retried on the next tick
    } finally {
      renewing = false;
    }
  }

  /** Before an external write: still the holder with `epoch`, and at least `marginMs` left on the database clock. */
  async function fence(epoch) {
    if (!check() || held.epoch !== epoch) throw lostError(key, `not the leader of epoch ${epoch}`);
    let ok;
    try {
      ok = await bounded(collection.findOne(
        filter({ holder: processId, epoch, $expr: { $gt: ['$expiresAt', { $add: ['$$NOW', marginMs] }] } }),
        { projection: { _id: 1 } },
      ), opMs, 'lease check');
    } catch (e) {
      throw lostError(key, `the lease of epoch ${epoch} could not be checked (${e?.message || e})`);
    }
    if (!ok) {
      if (held?.epoch === epoch) lose('the lease check before a write failed');
      throw lostError(key, `the lease of epoch ${epoch} is no longer held`);
    }
  }

  /** Gives the lease up (clean stop, failed start): another process takes it without waiting for the TTL. */
  async function release() {
    const mine = held;
    held = null;
    if (!mine) return false;
    await bounded(collection.updateOne(filter({ holder: processId, epoch: mine.epoch }), [{ $set: { expiresAt: '$$NOW' } }]),
      opMs, 'lease release');
    return true;
  }

  return {
    key,
    processId,
    acquire,
    renew,
    check,
    fence,
    release,
    get held() { return held != null; },
    get epoch() { return held ? held.epoch : null; },
    status() {
      return {
        leader: held != null,
        leaseEpoch: held ? held.epoch : (last?.epoch ?? null),
        leaseHolder: held ? processId : (last?.holder ?? null),
      };
    },
  };
}

/**
 * Runs work only while this process holds its lease: every `renewMs` it renews (holder) or tries to take the
 * lease (standby); `onAcquire({ epoch })` starts the work, `onLose(why)` stops it (`why` is `'stopping'` on
 * `stop()`). A start that throws releases the lease again. Ticks never overlap and never throw.
 *
 * @param {object} opts
 * @param {ReturnType<typeof createDbLease>} opts.lease
 * @param {number} opts.renewMs
 * @param {(o: { epoch: number }) => (void|Promise<void>)} [opts.onAcquire]
 * @param {(why: string) => (void|Promise<void>)} [opts.onLose]
 * @param {{ log: Function, warn: Function, error: Function }} [opts.logger]
 * @param {boolean} [opts.timer] — default true; false: the caller drives `tick()` (tests)
 */
export function createLeasedRunner({ lease, renewMs, onAcquire = () => {}, onLose = () => {}, logger = console, timer = true }) {
  if (!lease) throw new Error('createLeasedRunner requires a lease');
  if (!(renewMs > 0)) throw new Error('createLeasedRunner requires renewMs > 0');
  let running = null; // the epoch the work was started under
  let ticking = null;
  let interval = null;
  let stopped = false;
  let lastError = null;

  async function stopWork(why) {
    if (running == null) return;
    const epoch = running;
    running = null;
    logger.warn(`[job-lease] ${lease.key}: ${lease.processId} stopped the work of epoch ${epoch}: ${why}`);
    try { await onLose(why); } catch (e) { logger.error(`[job-lease] ${lease.key}: stopping the work failed: ${e?.message || e}`); }
  }

  async function step() {
    if (lease.held) await lease.renew();
    if (!lease.held) {
      if (running != null) { await stopWork('the lease was lost'); return; }
      if (!(await lease.acquire())) return;
      const { epoch } = lease;
      running = epoch;
      logger.log(`[job-lease] ${lease.key}: ${lease.processId} holds the lease (epoch ${epoch})`);
      try {
        await onAcquire({ epoch });
      } catch (e) {
        logger.error(`[job-lease] ${lease.key}: the work did not start (${e?.message || e}); releasing the lease`);
        running = null;
        await lease.release().catch(() => {});
      }
    }
  }

  function tick() {
    if (stopped) return Promise.resolve();
    if (ticking) return ticking;
    ticking = (async () => {
      try { await step(); lastError = null; } catch (e) {
        lastError = e?.message || String(e);
        logger.error(`[job-lease] ${lease.key}: ${lastError}`);
      } finally { ticking = null; }
    })();
    return ticking;
  }

  return {
    key: lease.key,
    /** Starts competing; resolves after the first attempt (held or not). */
    async start() {
      stopped = false;
      if (timer && !interval) {
        interval = setInterval(() => { void tick(); }, renewMs);
        interval.unref?.();
      }
      await tick();
    },
    tick,
    /** Stops the work (when running) and releases the lease. */
    async stop() {
      stopped = true;
      if (interval) { clearInterval(interval); interval = null; }
      if (ticking) await ticking.catch(() => {});
      await stopWork('stopping');
      await lease.release().catch((e) => logger.warn(`[job-lease] ${lease.key}: release failed (it lapses by itself): ${e?.message || e}`));
    },
    isHolder: () => running != null && lease.held,
    status: () => ({ ...lease.status(), running: running != null, lastError }),
  };
}

/**
 * Lease key namespaces the platform's orphan monitor watches in the platform lease collection (`jobleases`).
 * `platform:` is CORE's own; a product module that keeps a lease there (the in-house round loops:
 * `inhouse:rounds:`) registers its prefix once, so a lease of its that nobody holds raises the same alert.
 * A prefix ends with `:` and holds no regex metacharacters beyond what `createLeaseOrphanCheck` escapes.
 */
const leaseNamespaceSet = new Set(['platform:']);
const NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9-]*(?::[a-z0-9][a-z0-9-]*)*:$/;

/** Adds a lease key prefix to the orphan monitor (idempotent). @param {string} prefix e.g. `inhouse:rounds:` */
export function registerLeaseNamespace(prefix) {
  if (typeof prefix !== 'string' || !NAMESPACE_PATTERN.test(prefix)) {
    throw new TypeError(`Invalid lease namespace ${String(prefix)}: expected lowercase segments ending with ':'`);
  }
  leaseNamespaceSet.add(prefix);
}

/** The registered lease key prefixes, `platform:` first. @returns {string[]} */
export function leaseNamespaces() {
  return [...leaseNamespaceSet];
}

/**
 * Alerts when a lease has been expired for longer than `orphanMs`: no process runs that work (every worker is
 * down, or none has it enabled). Meant for every instance, web ones included, so a dead worker is noticed. One
 * alert per lease per orphaned spell; a recovery is logged. Times on the database clock.
 *
 * @param {object} opts
 * @param {object} opts.collection — the lease collection (native driver)
 * @param {string} [opts.prefix] — lease keys that start with it
 * @param {string[]|(() => string[])} [opts.prefixes] — several prefixes; a function is read on every check, so
 *   a namespace registered after the monitor started is watched from the next check (`leaseNamespaces`)
 * @param {number} [opts.orphanMs] — default 2 minutes
 * @param {(level: string, category: string, message: string, meta?: object) => unknown} [opts.alert]
 * @param {object} [opts.logger]
 */
export function createLeaseOrphanCheck({ collection, prefix, prefixes, orphanMs = 120_000, alert = null, logger = console }) {
  if (prefix == null && prefixes == null) throw new Error('createLeaseOrphanCheck requires a prefix or prefixes');
  const alerted = new Set();
  const escape = (p) => String(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const current = () => {
    const list = typeof prefixes === 'function' ? prefixes() : (prefixes ?? [prefix]);
    return [...new Set(list.filter((p) => typeof p === 'string' && p !== ''))];
  };
  return async function checkOrphans() {
    const watched = current();
    if (!watched.length) return [];
    let rows;
    try {
      rows = await collection.aggregate([
        { $match: { _id: { $regex: `^(?:${watched.map(escape).join('|')})` } } },
        { $project: { holder: 1, expiredForMs: { $max: [0, { $subtract: ['$$NOW', '$expiresAt'] }] } } },
      ]).toArray();
    } catch (e) {
      logger.warn(`[job-lease] orphan check failed: ${e?.message || e}`);
      return [];
    }
    const orphaned = [];
    const seen = new Set();
    for (const r of rows) {
      seen.add(r._id);
      const expiredForMs = Number(r.expiredForMs) || 0;
      if (expiredForMs > orphanMs) {
        orphaned.push(r._id);
        if (!alerted.has(r._id)) {
          alerted.add(r._id);
          const message = `Background job lease ${r._id} has had no holder for ${Math.round(expiredForMs / 1000)} s: no instance is running it (last holder ${r.holder}).`;
          logger.error(`[job-lease] ${message}`);
          if (alert) Promise.resolve().then(() => alert('CRITICAL', 'job_lease_orphaned', message, { key: r._id, lastHolder: r.holder })).catch(() => {});
        }
      } else if (alerted.delete(r._id)) {
        logger.log(`[job-lease] ${r._id}: held again by ${r.holder}`);
      }
    }
    // A lease document that is gone (removed by hand, its module uninstalled) ends its spell too.
    for (const key of alerted) if (!seen.has(key)) alerted.delete(key);
    return orphaned;
  };
}
