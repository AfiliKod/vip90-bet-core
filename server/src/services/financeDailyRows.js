import TenantDailyStat from '../models/TenantDailyStat.js';
import TenantModuleDailyStat from '../models/TenantModuleDailyStat.js';
import Tenant from '../models/Tenant.js';
import { loadModuleCurrencyMap } from './moduleCurrencyMap.js';
import { fromMinorUnits, toMinorUnits } from '../platform/services/commissionCalculator.js';

/**
 * The one place where product module figures (`TenantModuleDailyStat`) join CORE's custodial daily
 * figures (`TenantDailyStat`) for finance consumers: NGR, revenue share, partner statements, platform
 * reports and partner metrics all read their daily rows through `loadFinanceDailyRows`, so no consumer
 * can add module figures twice or forget them.
 *
 * Rules (docs/product/12-cok-operator.md "Product module figures"):
 * - `casinoTurnover`, `casinoGgr`, `sportsTurnover`, `sportsGgrRealized`, `bonusCost`, `providerFees`
 *   are added to the custodial columns of the same name, so they enter every NGR input.
 * - `feeRevenue` / `feeRevenueCount` are operator income outside GGR: carried as their own columns,
 *   never added to GGR, NGR or a commission base.
 * - A module row is converted to its reporting currency with the platform table
 *   (`moduleCurrencyMap.js`); a row whose currency is neither a CORE currency nor validly mapped is
 *   excluded from every figure and reported in `warnings`.
 * - A day of a tenant without module rows is returned as the unchanged custodial document, so the
 *   figures of a custodial-only tenant are byte-identical to reading `TenantDailyStat` directly.
 * Module rows are merged into the tenant's brand-less custodial row of the same day and reporting
 * currency; without one, a row with zero custodial columns is added.
 */

/** Module columns added to the custodial columns of the same name (NGR inputs). */
export const MODULE_NGR_FIELDS = Object.freeze([
  'casinoTurnover', 'casinoGgr', 'sportsTurnover', 'sportsGgrRealized', 'bonusCost', 'providerFees',
]);
/** Module money columns that are operator income, never GGR. */
export const MODULE_INCOME_FIELDS = Object.freeze(['feeRevenue']);
const MONEY_FIELDS = [...MODULE_NGR_FIELDS, ...MODULE_INCOME_FIELDS];
const COUNT_FIELDS = ['feeRevenueCount', 'rounds', 'activePlayers'];

export const UNMAPPED_MODULE_CURRENCY = 'MODULE_CURRENCY_UNMAPPED';

const tenantKey = (tenantId) => String(tenantId?._id ?? tenantId);
const isBrandless = (row) => row.brandId === null || row.brandId === undefined;

function emptyModuleFigures() {
  const figures = { sources: [] };
  for (const field of MONEY_FIELDS) figures[field] = 0;
  for (const field of COUNT_FIELDS) figures[field] = 0;
  return figures;
}

/** Convert a module money value to minor units of the reporting currency (rounded once per value). */
function convertToMinor(value, rate) {
  return toMinorUnits(rate === 1 ? (value || 0) : (value || 0) * rate);
}

/**
 * Pure merge of custodial and module daily rows.
 * @param {object} params
 * @param {Array<object>} params.custodial `TenantDailyStat` documents (lean), in the caller's order
 * @param {Array<object>} params.moduleRows `TenantModuleDailyStat` documents (lean)
 * @param {{ coreCodes: Set<string>, mappings: Map<string, { currency: string, rate: number }>, invalid?: Map<string, string> }} params.currencyMap
 * @param {string} [params.currency] keep only rows in this reporting currency
 * @returns {{ rows: Array<object>, warnings: Array<object> }}
 *   `rows`: the custodial rows in their order (merged where module rows exist), then the module-only
 *   rows. A merged or module-only row also carries `feeRevenue`, `feeRevenueCount` and `moduleFigures`
 *   (the module share of each column, in the reporting currency, with the contributing `sources`).
 */
export function mergeFinanceDailyRows({ custodial = [], moduleRows = [], currencyMap, currency } = {}) {
  const { coreCodes, mappings, invalid = new Map() } = currencyMap;
  const warningsByKey = new Map();
  const moduleByKey = new Map();

  for (const row of moduleRows) {
    let target = null;
    let rate = 1;
    let reason = null;
    if (coreCodes.has(row.currency)) {
      target = row.currency;
    } else if (mappings.has(row.currency)) {
      ({ currency: target, rate } = mappings.get(row.currency));
    } else {
      reason = invalid.get(row.currency) || 'no reporting currency mapping';
    }

    if (!target) {
      const key = `${tenantKey(row.tenantId)}|${row.source}|${row.currency}`;
      let warning = warningsByKey.get(key);
      if (!warning) {
        warning = {
          code: UNMAPPED_MODULE_CURRENCY,
          tenantId: tenantKey(row.tenantId),
          source: row.source,
          currency: row.currency,
          reason,
          from: row.date,
          to: row.date,
          days: 0,
          excluded: Object.fromEntries(MONEY_FIELDS.map((field) => [field, 0])),
        };
        warningsByKey.set(key, warning);
      }
      warning.days += 1;
      if (row.date < warning.from) warning.from = row.date;
      if (row.date > warning.to) warning.to = row.date;
      for (const field of MONEY_FIELDS) warning.excluded[field] += row[field] || 0;
      continue;
    }
    if (currency && target !== currency) continue;

    const key = `${tenantKey(row.tenantId)}|${row.date}|${target}`;
    let entry = moduleByKey.get(key);
    if (!entry) {
      entry = { tenantId: row.tenantId, date: row.date, currency: target, cents: {}, counts: {}, sources: new Set() };
      for (const field of MONEY_FIELDS) entry.cents[field] = 0;
      for (const field of COUNT_FIELDS) entry.counts[field] = 0;
      moduleByKey.set(key, entry);
    }
    entry.sources.add(row.source);
    for (const field of MONEY_FIELDS) entry.cents[field] += convertToMinor(row[field], rate);
    for (const field of COUNT_FIELDS) entry.counts[field] += row[field] || 0;
  }

  const figuresOf = (entry) => {
    const figures = emptyModuleFigures();
    figures.sources = [...entry.sources].sort();
    for (const field of MONEY_FIELDS) figures[field] = fromMinorUnits(entry.cents[field]);
    for (const field of COUNT_FIELDS) figures[field] = entry.counts[field];
    return figures;
  };

  const rows = [];
  for (const row of custodial) {
    const key = `${tenantKey(row.tenantId)}|${row.date}|${row.currency}`;
    const entry = isBrandless(row) ? moduleByKey.get(key) : undefined;
    if (!entry) {
      rows.push(row);
      continue;
    }
    moduleByKey.delete(key);
    const merged = { ...row };
    for (const field of MODULE_NGR_FIELDS) {
      merged[field] = fromMinorUnits(toMinorUnits(row[field] || 0) + entry.cents[field]);
    }
    merged.activePlayers = (row.activePlayers || 0) + entry.counts.activePlayers;
    merged.feeRevenue = fromMinorUnits(entry.cents.feeRevenue);
    merged.feeRevenueCount = entry.counts.feeRevenueCount;
    merged.moduleFigures = figuresOf(entry);
    rows.push(merged);
  }

  for (const entry of moduleByKey.values()) {
    const figures = figuresOf(entry);
    rows.push({
      tenantId: entry.tenantId,
      brandId: null,
      date: entry.date,
      currency: entry.currency,
      ...Object.fromEntries(MODULE_NGR_FIELDS.map((field) => [field, figures[field]])),
      chargebacks: 0,
      chargebackCount: 0,
      providerFeesByProvider: {},
      deposits: 0,
      withdrawals: 0,
      activePlayers: figures.activePlayers,
      newPlayers: 0,
      depositors: 0,
      ftd: 0,
      feeRevenue: figures.feeRevenue,
      feeRevenueCount: figures.feeRevenueCount,
      moduleFigures: figures,
    });
  }

  const warnings = [...warningsByKey.values()];
  for (const warning of warnings) {
    for (const field of MONEY_FIELDS) warning.excluded[field] = Number(warning.excluded[field].toPrecision(15));
  }
  return { rows, warnings };
}

/**
 * Daily finance rows (custodial merged with module figures) for finance consumers.
 * @param {object} [query]
 * @param {Array<string|object>} [query.tenantIds] restrict to these tenants
 * @param {string} [query.from] first day (YYYY-MM-DD, inclusive)
 * @param {string} [query.to] last day (YYYY-MM-DD, inclusive)
 * @param {string} [query.currency] reporting currency filter
 * @param {object} [query.sort] custodial query sort; `{ date: 1 }` also orders the added module-only rows by date
 * @param {string} [query.populateTenant] tenant fields to populate on `tenantId` (custodial and module-only rows)
 * @returns {Promise<{ rows: Array<object>, warnings: Array<object> }>}
 */
export async function loadFinanceDailyRows({ tenantIds, from, to, currency, sort, populateTenant } = {}) {
  const filter = {};
  // Cast by each model's schema, as the consumers' former TenantDailyStat queries were.
  if (tenantIds) filter.tenantId = { $in: tenantIds };
  if (from || to) {
    filter.date = {};
    if (from) filter.date.$gte = from;
    if (to) filter.date.$lte = to;
  }

  let custodialQuery = TenantDailyStat.find(currency ? { ...filter, currency } : filter);
  if (sort) custodialQuery = custodialQuery.sort(sort);
  if (populateTenant) custodialQuery = custodialQuery.populate('tenantId', populateTenant);

  const [custodial, moduleRows] = await Promise.all([
    custodialQuery.lean(),
    TenantModuleDailyStat.find(filter).sort({ tenantId: 1, date: 1, source: 1, currency: 1 }).lean(),
  ]);
  if (moduleRows.length === 0) return { rows: custodial, warnings: [] };

  const currencyMap = await loadModuleCurrencyMap();
  const { rows, warnings } = mergeFinanceDailyRows({ custodial, moduleRows, currencyMap, currency });

  const added = rows.slice(custodial.length);
  if (populateTenant && added.length) {
    const tenants = await Tenant.find({ _id: { $in: added.map((row) => row.tenantId) } }).select(populateTenant).lean();
    const byId = new Map(tenants.map((tenant) => [String(tenant._id), tenant]));
    for (const row of added) row.tenantId = byId.get(tenantKey(row.tenantId)) ?? row.tenantId;
  }
  if (sort?.date === 1 && added.length) {
    // Stable: custodial rows keep their relative order.
    rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }
  return { rows, warnings };
}
