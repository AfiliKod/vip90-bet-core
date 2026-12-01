/**
 * Repair for documents the G3 tenantId backfill left unstamped (single mode only).
 *
 * The backfill (`backfill.js`, migration 0005) records each collection as completed once, so a
 * document written without a `tenantId` afterwards (an old process still running during the upgrade,
 * a restored dump, a manual import) is never stamped again. Such an account cannot play scoped
 * flows such as in-house rounds. `restampTenantId()` stamps the default tenant on every document
 * of the same collections, with the same "missing or null" rule, and touches no stamped document.
 * It keeps no checkpoint and can be re-run at any time; a second run reports zero.
 *
 * Multi mode is refused: there a document without a tenant cannot be attributed to one safely.
 * CLI: `node server/scripts/tenancy-restamp.mjs [--dry-run]`.
 */
import mongoose from 'mongoose';
import Tenant from '../models/Tenant.js';
import { getTenancyMode } from '../config/tenancy.js';
import { runAsPlatform } from './context.js';
import { loadAllModels } from './indexBuilder.js';
import { listTenantModelNames } from './models.js';
import { collectionsToBackfill, unassignedFilter } from './backfill.js';

export const RESTAMP_MULTI_MODE = 'TENANCY_RESTAMP_MULTI_MODE';

/**
 * @param {{ dryRun?: boolean }} [options] `dryRun` counts without writing
 * @returns {Promise<{ tenantId: string, dryRun: boolean, collections: Record<string, { unstamped: number, stamped: number }>, totalUnstamped: number, totalStamped: number }>}
 * @throws {Error} code `TENANCY_RESTAMP_MULTI_MODE` in multi mode; no default tenant; no tenant models
 */
export async function restampTenantId({ dryRun = false } = {}) {
  if (getTenancyMode() === 'multi') {
    throw Object.assign(new Error('tenancy restamp runs in single mode only (TENANCY_MODE=multi)'), { code: RESTAMP_MULTI_MODE });
  }
  await loadAllModels();
  if (listTenantModelNames().length === 0) {
    throw new Error('[tenancy] restamp: no tenant models registered after loading models; refusing to run');
  }
  return runAsPlatform('restamp-tenant-id', async () => {
    const def = await Tenant.findOne({ isDefault: true }).select('_id').lean();
    if (!def) throw new Error('Cannot restamp without a default tenant (run the migrations first)');
    const db = mongoose.connection.db;
    const existing = new Set((await db.listCollections().toArray()).map(c => c.name));
    const collections = {};
    let totalUnstamped = 0;
    let totalStamped = 0;
    for (const name of collectionsToBackfill(existing).sort()) {
      if (!existing.has(name)) continue;
      const coll = db.collection(name);
      const unstamped = await coll.countDocuments(unassignedFilter());
      let stamped = 0;
      if (!dryRun && unstamped > 0) {
        stamped = (await coll.updateMany(unassignedFilter(), { $set: { tenantId: def._id } })).modifiedCount;
      }
      collections[name] = { unstamped, stamped };
      totalUnstamped += unstamped;
      totalStamped += stamped;
    }
    return { tenantId: String(def._id), dryRun, collections, totalUnstamped, totalStamped };
  });
}

let warned = false;

/**
 * Startup check (single mode): log one warning when any User row has no `tenantId`.
 * Never throws; logs at most once per process.
 * @param {{ log?: (message: string) => void }} [options]
 * @returns {Promise<number>} the number of unstamped users found (0 in multi mode or after the first warning)
 */
export async function warnUnstampedUsers({ log = message => console.warn(message) } = {}) {
  if (warned || getTenancyMode() !== 'single') return 0;
  try {
    const count = await mongoose.connection.db.collection('users').countDocuments(unassignedFilter());
    if (count > 0) {
      warned = true;
      log(`[tenancy] ${count} user account(s) have no tenantId; scoped flows (e.g. in-house rounds) refuse them. `
        + 'Run: node server/scripts/tenancy-restamp.mjs --dry-run, then without --dry-run');
    }
    return count;
  } catch (err) {
    console.warn(`[tenancy] unstamped-user check failed: ${err?.message || err}`);
    return 0;
  }
}

/** Test hook: allow the startup warning again. */
export function resetUnstampedUserWarning() {
  warned = false;
}
