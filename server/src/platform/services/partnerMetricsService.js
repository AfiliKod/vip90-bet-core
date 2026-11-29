import PartnerOperatorLink from '../../models/PartnerOperatorLink.js';
import { loadFinanceDailyRows } from '../../services/financeDailyRows.js';
import { fromMinorUnits, toMinorUnits } from './commissionCalculator.js';

export async function getPartnerLinkedTenantIds(partnerId) {
  const links = await PartnerOperatorLink.find({ partnerId, validTo: null }).select('tenantId').lean();
  return links.map((l) => l.tenantId);
}

export function applySmallCellSuppression(activePlayers) {
  if (typeof activePlayers === 'number' && activePlayers < 5) {
    return '<5';
  }
  return activePlayers;
}

function emptyTotals() {
  return {
    casinoTurnover: 0,
    casinoGgr: 0,
    sportsTurnover: 0,
    sportsGgrRealized: 0,
    bonusCost: 0,
    deposits: 0,
    withdrawals: 0,
    activePlayers: 0,
  };
}

function sumStats(stats) {
  const totals = emptyTotals();
  for (const s of stats) {
    totals.casinoTurnover += s.casinoTurnover || 0;
    totals.casinoGgr += s.casinoGgr || 0;
    totals.sportsTurnover += s.sportsTurnover || 0;
    totals.sportsGgrRealized += s.sportsGgrRealized || 0;
    totals.bonusCost += s.bonusCost || 0;
    totals.deposits += s.deposits || 0;
    totals.withdrawals += s.withdrawals || 0;
    totals.activePlayers += s.activePlayers || 0;
  }
  // Product module fee revenue (operator income outside GGR) appears only when a module reported it.
  const feeRows = stats.filter((s) => s.feeRevenue !== undefined);
  if (feeRows.length > 0) {
    totals.feeRevenue = fromMinorUnits(feeRows.reduce((sum, s) => sum + toMinorUnits(s.feeRevenue || 0), 0));
    totals.feeRevenueCount = feeRows.reduce((sum, s) => sum + (s.feeRevenueCount || 0), 0);
  }
  totals.activePlayers = applySmallCellSuppression(totals.activePlayers);
  return totals;
}

/** Custodial daily stats merged with product module figures (services/financeDailyRows.js). */
async function loadStats(tenantIds, { from, to } = {}) {
  return loadFinanceDailyRows({ tenantIds, from, to });
}

export async function getPortfolioMetrics(partnerId, { from, to } = {}) {
  const tenantIds = await getPartnerLinkedTenantIds(partnerId);
  const { rows: stats, warnings } = await loadStats(tenantIds, { from, to });
  // Totals only: raw per-day rows would expose unsuppressed small cells (K27).
  return { tenantCount: tenantIds.length, totals: sumStats(stats), ...(warnings.length ? { warnings } : {}) };
}

export async function getTenantMetrics(partnerId, tenantId, { from, to } = {}) {
  const linked = await PartnerOperatorLink.exists({ partnerId, tenantId, validTo: null });
  if (!linked) return { metrics: null };
  const { rows: stats, warnings } = await loadStats([tenantId], { from, to });
  return { metrics: sumStats(stats), ...(warnings.length ? { warnings } : {}) };
}
