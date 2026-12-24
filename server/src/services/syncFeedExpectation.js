/**
 * Whether the platform-wide odds feeds (`live`, `upcomingOdds`) are expected to run (D-10): sports betting is
 * offered somewhere. The feeds are one set per deployment, shared by every tenant, so:
 *
 * - single mode: the install's `betting` module is usable (enabled and licensed, `isModuleUsable`);
 * - multi mode: `betting` is licensed and enabled for at least one active tenant (each tenant's own module setting,
 *   read with the same resolution as its requests). No tenant with sports: nothing to watch.
 *
 * `null` when it cannot be told now (no database, a setting unreadable): `syncHealth` keeps its last answer.
 */
import mongoose from 'mongoose';
import { getTenancyMode } from '../config/tenancy.js';

export const BETTING_MODULE_ID = 'betting';

/**
 * @param {object} [deps] injectable for tests
 * @returns {Promise<boolean|null>}
 */
export async function isSportsBettingOffered({
  mode = getTenancyMode(),
  connected = () => mongoose.connection.readyState === 1,
  isLicensed,
  enabledState,
  activeTenantIds,
  withTenant,
} = {}) {
  if (!connected()) return null;
  if (!isLicensed || !enabledState || !activeTenantIds || !withTenant) {
    const [{ licenseStore }, { moduleStore }, { default: Tenant }, { runWithTenant }] = await Promise.all([
      import('./licensing/index.js'),
      import('../modules/index.js'),
      import('../models/Tenant.js'),
      import('../tenancy/context.js'),
    ]);
    isLicensed ??= (id) => licenseStore.isLicensed(id);
    enabledState ??= (id) => moduleStore.enabledState(id);
    activeTenantIds ??= async () => (await Tenant.find({ status: 'active' }).select('_id').lean()).map((t) => t._id);
    withTenant ??= (tenantId, fn) => runWithTenant(tenantId, fn);
  }

  if (!(await isLicensed(BETTING_MODULE_ID))) return false;
  if (mode !== 'multi') return enabledState(BETTING_MODULE_ID);

  let unknown = false;
  for (const tenantId of await activeTenantIds()) {
    const state = await withTenant(tenantId, () => enabledState(BETTING_MODULE_ID));
    if (state === true) return true;
    if (state === null) unknown = true;
  }
  return unknown ? null : false;
}
