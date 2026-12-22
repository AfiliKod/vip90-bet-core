import { forEachTenant } from '../tenancy/forEachTenant.js';
import { retryDueRewardPayouts } from '../services/rewardPayout.js';

/**
 * Every minute, per tenant: deliver the reward payouts a product module has not taken yet (a hook that
 * threw, after its back-off; a payout left `pending` by a crash between the commit and its delivery;
 * a delivery whose lease ran out). Suspended and closed tenants are included: a reward earned before
 * still has to reach the player. Custodial tenants have no payout rows, so the run is a no-op there.
 */
export async function runRewardPayoutsOnce({ now = new Date(), retry = retryDueRewardPayouts } = {}) {
  return forEachTenant(async () => {
    const results = await retry({ now });
    return {
      delivered: results.filter((r) => r.status === 'paid').length,
      failed: results.filter((r) => r.status === 'failed').length,
    };
  }, { status: ['active', 'suspended', 'closed'] });
}

let timer = null;
let running = false;

export function startRewardPayoutsJob({ intervalMs = 60 * 1000 } = {}) {
  if (timer) return timer;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runRewardPayoutsOnce(); }
    catch (e) { console.error('[reward-payout] tick failed:', e.message); }
    finally { running = false; }
  };
  setTimeout(tick, 20 * 1000).unref?.();
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return timer;
}
