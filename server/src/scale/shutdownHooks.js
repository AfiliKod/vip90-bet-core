/**
 * Work a product module must finish when this process stops cleanly (SIGTERM, SIGINT, a lost platform lease):
 * typically giving up a lease of its own namespace so another process takes the work over at once instead of
 * after the lease TTL (the in-house round loops release `inhouse:rounds:<game>`).
 *
 * A module registers a callback with `registerShutdownHook(name, fn)` (CORE never imports the module: the
 * module imports this file). CORE's graceful shutdown (`server.js`) calls `runShutdownHooks()` once, before it
 * closes the shared store and the database connection: every hook runs at the same time and the whole run is
 * bounded by one deadline (`SHUTDOWN_HOOK_TIMEOUT_MS`, default 5 s), so a hook that hangs (a partitioned
 * database) never holds the process past it. A hook that throws or times out is logged; the others still run
 * and shutdown goes on. A lease left unreleased that way lapses by itself after its TTL.
 */

export const DEFAULT_SHUTDOWN_HOOK_TIMEOUT_MS = 5000;
const MAX_SHUTDOWN_HOOK_TIMEOUT_MS = 60_000;

/** `SHUTDOWN_HOOK_TIMEOUT_MS` (a positive integer up to 60 000), otherwise the 5 s default. */
export function shutdownHookTimeoutMs(env = process.env) {
  const n = Number(String(env.SHUTDOWN_HOOK_TIMEOUT_MS ?? '').trim());
  return Number.isInteger(n) && n > 0 && n <= MAX_SHUTDOWN_HOOK_TIMEOUT_MS ? n : DEFAULT_SHUTDOWN_HOOK_TIMEOUT_MS;
}

/** A hook registry; the process-wide one is exported below, tests make their own. */
export function createShutdownHooks() {
  let hooks = [];

  /**
   * @param {string} name — for the log (e.g. `inhouse:rounds:crash`)
   * @param {() => (void|Promise<void>)} fn
   * @returns {() => void} unregisters this hook (a stopped component that already cleaned up)
   */
  function register(name, fn) {
    if (typeof name !== 'string' || name === '') throw new TypeError('registerShutdownHook requires a name');
    if (typeof fn !== 'function') throw new TypeError(`registerShutdownHook ${name} requires a function`);
    const entry = { name, fn };
    hooks.push(entry);
    return () => { hooks = hooks.filter((h) => h !== entry); };
  }

  /**
   * Runs every registered hook once, concurrently, within `timeoutMs`. Never throws.
   * @param {{ timeoutMs?: number, logger?: { log: Function, warn: Function, error: Function } }} [opts]
   * @returns {Promise<{ done: string[], failed: string[], timedOut: string[] }>}
   */
  async function run({ timeoutMs = shutdownHookTimeoutMs(), logger = console } = {}) {
    const list = hooks;
    hooks = [];
    const result = { done: [], failed: [], timedOut: [] };
    if (!list.length) return result;
    const pending = new Set(list);
    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    });
    const runs = list.map(async (entry) => {
      const { name, fn } = entry;
      try {
        await fn();
        result.done.push(name);
      } catch (e) {
        result.failed.push(name);
        logger.error(`[shutdown] ${name} failed: ${e?.message || e}`);
      } finally {
        pending.delete(entry);
      }
    });
    await Promise.race([Promise.all(runs), deadline]);
    clearTimeout(timer);
    for (const { name } of pending) {
      result.timedOut.push(name);
      logger.warn(`[shutdown] ${name} did not finish within ${timeoutMs} ms; shutdown goes on`);
    }
    return result;
  }

  return { register, run, size: () => hooks.length };
}

const processHooks = createShutdownHooks();

/** Registers a callback CORE runs on graceful shutdown (see the file comment). */
export const registerShutdownHook = (name, fn) => processHooks.register(name, fn);
/** CORE's graceful shutdown: runs the registered hooks once, bounded by `SHUTDOWN_HOOK_TIMEOUT_MS`. */
export const runShutdownHooks = (opts) => processHooks.run(opts);
