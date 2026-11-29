import { aggregateTenantDailyStat } from '../services/tenantDailyStat.js';
import { forEachTenant } from '../tenancy/forEachTenant.js';
import { getActiveCurrency } from '../currency/index.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Fixed daily run time (UTC): early enough that yesterday is final for NGR and statements. */
export const TENANT_DAILY_STATS_UTC = Object.freeze({ hour: 0, minute: 30 });
/** Tenants whose daily figures are kept current; a closed tenant's history no longer changes. */
const TENANT_STATUSES = ['active', 'suspended'];

const dayOf = (date) => date.toISOString().slice(0, 10);

/** The UTC days one run recomputes: yesterday (now final) and today (partial). */
export function daysToAggregate(now = new Date()) {
  return [dayOf(new Date(now.getTime() - DAY_MS)), dayOf(now)];
}

/** Milliseconds from `now` to the next run at `TENANT_DAILY_STATS_UTC`. */
export function msUntilNextRun(now = new Date(), { hour, minute } = TENANT_DAILY_STATS_UTC) {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute);
  return next > now.getTime() ? next - now.getTime() : next + DAY_MS - now.getTime();
}

/**
 * Recompute the daily statistics of every active or suspended tenant for yesterday and today:
 * the custodial `TenantDailyStat` row in the tenant's active currency, then the finance-source rows
 * of the product modules the tenant is entitled to (each with its own `lookbackDays`). Every write is
 * an upsert/replace of the same keys, so a re-run, an overlapping run or a run on two instances
 * yields the same rows. A failing day does not stop the tenant's other day or other tenants.
 * @returns {Promise<Array<{ tenantId, result?: { days: string[], currency: string }, error?: Error }>>}
 */
export async function runTenantDailyStatsJobOnce({
  now = new Date(),
  aggregate = aggregateTenantDailyStat,
  resolveCurrency = async () => (await getActiveCurrency()).code,
} = {}) {
  const days = daysToAggregate(now);
  return forEachTenant(async (tenant) => {
    // Single mode before the default tenant exists: there is no tenant to aggregate yet.
    if (!tenant) return { days: [], currency: null, skipped: true };
    const currency = await resolveCurrency(tenant);
    const errors = [];
    for (const day of days) {
      try {
        await aggregate(tenant._id, day, { currency });
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, `Daily stats failed for ${errors.length} day(s): ${errors.map((e) => e.message).join('; ')}`);
    return { days, currency };
  }, { status: TENANT_STATUSES });
}

/**
 * Start the daily aggregation at `TENANT_DAILY_STATS_UTC` each day.
 *
 * CORE has no distributed job lock: like its other jobs this assumes a single application instance.
 * A second instance would recompute the same rows with the same result (the run is idempotent), only
 * doubling the work. Runs never overlap within one process.
 * @returns {{ stop(): void }}
 */
export function startTenantDailyStatsJob({ run = runTenantDailyStatsJobOnce, logger = console } = {}) {
  let timer = null;
  let running = false;
  let stopped = false;

  async function tick() {
    if (running) return;
    running = true;
    try {
      const results = await run();
      const failed = results.filter((r) => r.error);
      if (failed.length) logger.error(`[tenantDailyStats] ${failed.length} tenant(s) failed`);
    } catch (error) {
      logger.error('[tenantDailyStats] error:', error.message);
    } finally {
      running = false;
    }
  }

  function schedule() {
    if (stopped) return;
    timer = setTimeout(async () => {
      await tick();
      schedule();
    }, msUntilNextRun());
    timer.unref?.();
  }

  schedule();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
