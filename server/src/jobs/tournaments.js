import Tournament from '../models/Tournament.js';
import { forEachTenant } from '../tenancy/forEachTenant.js';
import { refreshTournament, simulateDemoTick, ensureDemoAutopilot, isDemoModeOn } from '../services/tournaments/service.js';

/**
 * Every minute, per tenant: demo autopilot and demo moves (demo mode only),
 * then scores, pool and standings of every published tournament; tournaments
 * past endsAt get their final standings (spec §5, §7).
 */
export async function runTournamentsTickOnce({ now = new Date() } = {}) {
  return forEachTenant(async () => {
    const demo = isDemoModeOn();
    if (demo) await ensureDemoAutopilot({ now });
    const open = await Tournament.find({ status: 'published' });
    let refreshed = 0;
    for (const t of open) {
      try {
        if (demo && t.isDemo) await simulateDemoTick(t, { now });
        await refreshTournament(await Tournament.findById(t._id), { now });
        refreshed += 1;
      } catch (e) {
        console.error(`[tournaments] ${t._id}: ${e.message}`);
      }
    }
    return { refreshed };
  });
}

let timer = null;
let running = false;

export function startTournamentsJob({ intervalMs = 60 * 1000 } = {}) {
  if (timer) return timer;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runTournamentsTickOnce(); }
    catch (e) { console.error('[tournaments] tick failed:', e.message); }
    finally { running = false; }
  };
  setTimeout(tick, 15 * 1000).unref?.();
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return timer;
}
