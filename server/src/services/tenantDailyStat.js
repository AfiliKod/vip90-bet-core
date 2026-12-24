import mongoose from 'mongoose';
import User from '../models/User.js';
import Transaction from '../models/Transaction.js';
import Bet from '../models/Bet.js';
import CasinoRound from '../models/CasinoRound.js';
import TenantDailyStat from '../models/TenantDailyStat.js';
import TenantModuleDailyStat from '../models/TenantModuleDailyStat.js';
import RewardPayout from '../models/RewardPayout.js';
import ProviderFeeSchedule from '../models/ProviderFeeSchedule.js';
import { runAsPlatform, runWithTenant } from '../tenancy/context.js';
import { extensions } from '../extensions/index.js';
import { loadFinanceDailyRows } from './financeDailyRows.js';
import { fromMinorUnits, multiplyMinorUnitsByRate, toMinorUnits } from '../platform/services/commissionCalculator.js';
import { DEFAULT_CURRENCY_CODE } from '../currency/registry.js';

const DAY_MS = 86_400_000;
const DEPOSIT_TYPES = ['deposit', 'crypto_deposit'];
const WITHDRAW_TYPES = ['withdraw', 'crypto_withdraw'];
/** Ledger kinds of the reward figures, mapped to their `TenantDailyStat` column. */
export const REWARD_LEDGER_COLUMNS = Object.freeze({
  bonus: 'bonusGranted',
  bonus_forfeit: 'bonusForfeited',
  tournament_prize: 'tournamentPrizes',
  tournament_entry: 'tournamentEntryFees',
  tournament_refund: 'tournamentRefunds',
});
/** `RewardPayout` kinds (rewards handed to a product module) mapped to the same columns. */
export const REWARD_PAYOUT_COLUMNS = Object.freeze({
  promotion_bonus: 'bonusGranted',
  tournament_prize: 'tournamentPrizes',
  tournament_refund: 'tournamentRefunds',
});
const REWARD_COLUMNS = ['bonusGranted', 'bonusForfeited', 'tournamentPrizes', 'tournamentEntryFees', 'tournamentRefunds'];

/**
 * Reward figures of one day: per column the absolute sum of its ledger rows plus the payouts a product
 * module took, and `bonusCost`, the net reward cost NGR deducts:
 * bonuses granted + tournament prizes − bonuses forfeited − (entry fees − entry refunds).
 * Entry fees fund the prize pool, so a day of entries without prizes has a negative cost.
 * `forfeitRows` (`[{ total }]`): promotion bonuses a module took and later reported forfeited
 * (`RewardPayout.forfeitedAmount`), added to `bonusForfeited` like a custodial `bonus_forfeit` row.
 */
export function rewardFigures(ledgerRows = [], payoutRows = [], forfeitRows = []) {
  const cents = Object.fromEntries(REWARD_COLUMNS.map((c) => [c, 0]));
  for (const row of ledgerRows) {
    const column = REWARD_LEDGER_COLUMNS[row._id];
    if (column) cents[column] += toMinorUnits(row.total || 0);
  }
  let payoutCents = 0;
  for (const row of payoutRows) {
    const column = REWARD_PAYOUT_COLUMNS[row._id];
    if (!column) continue;
    const value = toMinorUnits(row.total || 0);
    cents[column] += value;
    payoutCents += value;
  }
  for (const row of forfeitRows) cents.bonusForfeited += toMinorUnits(row.total || 0);
  const costCents = cents.bonusGranted + cents.tournamentPrizes - cents.bonusForfeited
    - (cents.tournamentEntryFees - cents.tournamentRefunds);
  return {
    ...Object.fromEntries(REWARD_COLUMNS.map((c) => [c, fromMinorUnits(cents[c])])),
    rewardPayouts: fromMinorUnits(payoutCents),
    bonusCost: fromMinorUnits(costCents),
  };
}

function activeProviderFeeSchedule(schedules, tenantId, provider, dayStart) {
  const isActive = (schedule) => {
    const from = new Date(schedule.validFrom).getTime();
    const to = schedule.validTo ? new Date(schedule.validTo).getTime() : null;
    return schedule.provider === provider && from <= dayStart.getTime() && (to === null || to > dayStart.getTime());
  };

  return schedules.find((schedule) => String(schedule.tenantId) === String(tenantId) && isActive(schedule))
    || schedules.find((schedule) => schedule.tenantId === null && isActive(schedule));
}

/**
 * Recompute one tenant/day/currency CORE row; bot, seed and demo activity is excluded (spec §4.3.6).
 * The reward columns also count the rewards CORE handed to a product module (`RewardPayout`, paid).
 * Then, unless `moduleSources` is false, recompute the rows of the installed product modules'
 * finance sources the tenant is entitled to (`aggregateModuleDailyStats`); they are stored apart in
 * `TenantModuleDailyStat` and never change the custodial row returned here.
 */
export async function aggregateTenantDailyStat(tenantId, dateStr, {
  currency = DEFAULT_CURRENCY_CODE, brandId = null, moduleSources = true, registry = extensions,
} = {}) {
  const tid = new mongoose.Types.ObjectId(tenantId);
  const start = new Date(`${dateStr}T00:00:00.000Z`);
  const end = new Date(start.getTime() + DAY_MS);

  const custodial = await runAsPlatform('tenant-daily-stat-aggregation', async () => {
    const excludedUserIds = await User.find({
      tenantId: tid,
      $or: [{ isBot: true }, { isSeed: true }],
    }).distinct('_id');

    const dayMatch = {
      tenantId: tid,
      createdAt: { $gte: start, $lt: end },
      isSeed: { $ne: true },
      userId: { $nin: excludedUserIds },
    };

    const [depositRows, withdrawRows, casinoRows, providerCasinoRows, sportsRows, rewardRows, payoutRows, forfeitRows, chargebackRows, newPlayers] = await Promise.all([
      Transaction.aggregate([
        { $match: { ...dayMatch, type: { $in: DEPOSIT_TYPES }, status: 'completed', currency } },
        { $group: { _id: null, total: { $sum: '$amount' }, players: { $addToSet: '$userId' } } },
      ]),
      Transaction.aggregate([
        // Withdrawals are negative ledger amounts; positive rows are refunds.
        { $match: { ...dayMatch, type: { $in: WITHDRAW_TYPES }, status: 'completed', currency, amount: { $lt: 0 } } },
        { $group: { _id: null, total: { $sum: { $abs: '$amount' } }, players: { $addToSet: '$userId' } } },
      ]),
      CasinoRound.aggregate([
        { $match: { ...dayMatch, currency } },
        { $group: { _id: null, turnover: { $sum: '$bet' }, ggr: { $sum: { $subtract: ['$bet', '$payout'] } }, players: { $addToSet: '$userId' } } },
      ]),
      CasinoRound.aggregate([
        { $match: { ...dayMatch, currency } },
        { $group: { _id: '$provider', ggr: { $sum: { $subtract: ['$bet', '$payout'] } } } },
      ]),
      Bet.aggregate([
        { $match: { ...dayMatch, currency, status: { $ne: 'cancelled' } } },
        {
          $group: {
            _id: null,
            turnover: { $sum: '$stake' },
            ggr: {
              $sum: {
                $cond: [
                  { $in: ['$status', ['won', 'lost']] },
                  { $subtract: ['$stake', { $cond: [{ $eq: ['$status', 'won'] }, '$potentialWin', 0] }] },
                  0,
                ],
              },
            },
            players: { $addToSet: '$userId' },
          },
        },
      ]),
      Transaction.aggregate([
        { $match: { ...dayMatch, type: { $in: Object.keys(REWARD_LEDGER_COLUMNS) }, status: 'completed', currency } },
        // Entry fees and forfeits are negative ledger amounts: every column is an absolute sum.
        { $group: { _id: '$type', total: { $sum: { $abs: '$amount' } } } },
      ]),
      // Rewards a product module took for a noncustodial tenant (services/rewardPayout.js): counted on the
      // day they were handed over; a payout still pending or failed is not a cost yet.
      RewardPayout.aggregate([
        { $match: { tenantId: tid, status: 'paid', paidAt: { $gte: start, $lt: end }, currency, userId: { $nin: excludedUserIds } } },
        { $group: { _id: '$kind', total: { $sum: '$amount' } } },
      ]),
      // Promotion bonuses such a module reported forfeited (wagering not met): subtracted on the day
      // CORE recorded the forfeit (recordRewardPayoutForfeit), whatever day the payout was counted.
      RewardPayout.aggregate([
        { $match: { tenantId: tid, status: 'paid', forfeitedAt: { $gte: start, $lt: end }, currency, userId: { $nin: excludedUserIds } } },
        { $group: { _id: null, total: { $sum: '$forfeitedAmount' } } },
      ]),
      Transaction.aggregate([
        { $match: { ...dayMatch, type: 'chargeback', status: 'completed', currency } },
        { $group: { _id: null, total: { $sum: { $abs: '$amount' } }, count: { $sum: 1 } } },
      ]),
      User.countDocuments({
        tenantId: tid,
        isBot: { $ne: true },
        isSeed: { $ne: true },
        createdAt: { $gte: start, $lt: end },
      }),
    ]);

    const depositors = depositRows[0]?.players ?? [];
    const activeIds = new Set();
    for (const row of [depositRows[0], withdrawRows[0], casinoRows[0], sportsRows[0]]) {
      for (const id of row?.players ?? []) activeIds.add(String(id));
    }

    // FTD: today's depositors whose first-ever completed deposit falls on this day.
    const [ftdRow] = depositors.length === 0 ? [] : await Transaction.aggregate([
      { $match: { tenantId: tid, type: { $in: DEPOSIT_TYPES }, status: 'completed', currency, isSeed: { $ne: true }, userId: { $in: depositors } } },
      { $group: { _id: '$userId', firstAt: { $min: '$createdAt' } } },
      { $match: { firstAt: { $gte: start, $lt: end } } },
      { $count: 'count' },
    ]);

    const providers = providerCasinoRows.map((row) => row._id).filter(Boolean);
    const schedules = providers.length === 0 ? [] : await ProviderFeeSchedule.find({
      provider: { $in: providers },
      tenantId: { $in: [tid, null] },
      validFrom: { $lte: start },
      $or: [{ validTo: null }, { validTo: { $gt: start } }],
    }).lean();

    const providerFeesByProvider = {};
    let providerFeesCents = 0;
    for (const row of providerCasinoRows) {
      if (!row._id) continue;
      const ggrCents = toMinorUnits(row.ggr || 0);
      const schedule = activeProviderFeeSchedule(schedules, tid, row._id, start);
      // A provider with a losing day has no daily contracted percentage fee.
      const feeCents = ggrCents > 0 && schedule
        ? multiplyMinorUnitsByRate(ggrCents, schedule.rateOfGgr)
        : 0;
      providerFeesByProvider[row._id] = fromMinorUnits(feeCents);
      providerFeesCents += feeCents;
    }

    return TenantDailyStat.findOneAndUpdate(
      { tenantId: tid, brandId, date: dateStr, currency },
      {
        $set: {
          casinoTurnover: casinoRows[0]?.turnover ?? 0,
          casinoGgr: casinoRows[0]?.ggr ?? 0,
          sportsTurnover: sportsRows[0]?.turnover ?? 0,
          sportsGgrRealized: sportsRows[0]?.ggr ?? 0,
          ...rewardFigures(rewardRows, payoutRows, forfeitRows),
          chargebacks: chargebackRows[0]?.total ?? 0,
          chargebackCount: chargebackRows[0]?.count ?? 0,
          providerFees: fromMinorUnits(providerFeesCents),
          providerFeesByProvider,
          deposits: depositRows[0]?.total ?? 0,
          withdrawals: withdrawRows[0]?.total ?? 0,
          activePlayers: activeIds.size,
          newPlayers,
          depositors: depositors.length,
          ftd: ftdRow?.count ?? 0,
          computedAt: new Date(),
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  });

  if (moduleSources) await aggregateModuleDailyStats(tid, dateStr, { registry });
  return custodial;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Money columns a finance source may report (major units of the row's currency). */
const MODULE_MONEY_FIELDS = ['casinoTurnover', 'casinoGgr', 'sportsTurnover', 'sportsGgrRealized', 'bonusCost', 'providerFees', 'feeRevenue'];
/**
 * GGR may be negative (the players won); `bonusCost` may be negative on a day the module's forfeited
 * bonuses exceed what it granted (as CORE's own `bonusCost` can). Every other column is non-negative.
 */
const MODULE_SIGNED_FIELDS = new Set(['casinoGgr', 'sportsGgrRealized', 'bonusCost']);
/** Integer count columns. */
const MODULE_COUNT_FIELDS = ['feeRevenueCount', 'rounds', 'activePlayers'];
export const MODULE_STAT_FIELDS = Object.freeze([...MODULE_MONEY_FIELDS, ...MODULE_COUNT_FIELDS]);

function addDays(dateStr, days) {
  return new Date(Date.parse(`${dateStr}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function isCalendarDate(value) {
  return typeof value === 'string' && DATE_RE.test(value)
    && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
}

/**
 * Validate what a finance source returned for `[from, to]`. The whole result is refused (nothing is
 * written for that source) when one row breaks the contract.
 * @returns {Array<object>} rows with every column present (missing columns are 0)
 */
export function normalizeModuleDailyRows(rows, { source, from, to }) {
  const fail = (why) => { throw new TypeError(`Finance source ${source}: ${why}`); };
  if (!Array.isArray(rows)) fail('dailyStats must resolve to an array');
  const seen = new Set();
  return rows.map((row) => {
    if (!row || typeof row !== 'object') fail('rows must be objects');
    for (const field of Object.keys(row)) {
      if (field !== 'date' && field !== 'currency' && !MODULE_STAT_FIELDS.includes(field)) fail(`unknown field ${field}`);
    }
    if (!isCalendarDate(row.date)) fail(`invalid date ${row.date}`);
    if (row.date < from || row.date > to) fail(`date ${row.date} outside ${from}..${to}`);
    if (typeof row.currency !== 'string' || !/^[A-Za-z0-9._-]{1,16}$/.test(row.currency)) fail(`invalid currency ${row.currency}`);
    const id = `${row.date}|${row.currency}`;
    if (seen.has(id)) fail(`duplicate row ${row.date} ${row.currency}`);
    seen.add(id);
    const out = { date: row.date, currency: row.currency };
    for (const field of MODULE_MONEY_FIELDS) {
      const value = row[field] ?? 0;
      if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${field} must be a finite number`);
      if (value < 0 && !MODULE_SIGNED_FIELDS.has(field)) fail(`${field} must not be negative`);
      out[field] = value;
    }
    for (const field of MODULE_COUNT_FIELDS) {
      const value = row[field] ?? 0;
      if (!Number.isSafeInteger(value) || value < 0) fail(`${field} must be a non-negative integer`);
      out[field] = value;
    }
    return out;
  });
}

/**
 * Recompute the finance-source rows of one tenant for the day `dateStr` (and each source's
 * `lookbackDays` before it). Only sources of installed modules the tenant is entitled to are called;
 * each runs in the tenant's context. A source's rows for the range replace what was stored for that
 * source (rows it no longer reports are deleted), so a re-run is idempotent. Custodial
 * `TenantDailyStat` rows are never read or written here.
 * @param {string|mongoose.Types.ObjectId} tenantId
 * @param {string} dateStr YYYY-MM-DD (UTC)
 * @param {{ registry?: { financeSources(tenant): Promise<Array> } }} [options]
 * @returns {Promise<{ source: string, from: string, to: string, rows: number }[]>}
 * @throws {AggregateError} after every source ran, when one or more failed (their rows are left as they were)
 */
export async function aggregateModuleDailyStats(tenantId, dateStr, { registry = extensions } = {}) {
  if (!isCalendarDate(dateStr)) throw new TypeError(`Invalid date ${dateStr}`);
  const tid = new mongoose.Types.ObjectId(tenantId);

  return runAsPlatform('tenant-daily-stat-aggregation', async () => {
    const sources = await registry.financeSources(tid);
    if (!sources.length) return [];

    const excludedUserIds = (await User.find({
      tenantId: tid,
      $or: [{ isBot: true }, { isSeed: true }],
    }).distinct('_id')).map(String);

    const results = [];
    const errors = [];
    for (const { module, source, lookbackDays, dailyStats } of sources) {
      const from = addDays(dateStr, -lookbackDays);
      const to = dateStr;
      const range = {
        from,
        to,
        start: new Date(`${from}T00:00:00.000Z`),
        end: new Date(Date.parse(`${to}T00:00:00.000Z`) + DAY_MS),
        excludedUserIds,
      };
      try {
        const raw = await runWithTenant(tid, () => dailyStats(String(tid), range));
        const rows = normalizeModuleDailyRows(raw, { source, from, to });
        const computedAt = new Date();
        const ops = rows.map(({ date, currency, ...values }) => ({
          updateOne: {
            filter: { tenantId: tid, source, date, currency },
            update: { $set: { ...values, product: module, computedAt } },
            upsert: true,
          },
        }));
        if (ops.length) await TenantModuleDailyStat.bulkWrite(ops, { ordered: true });
        // Rows the source no longer reports for the range (for example every round voided).
        await TenantModuleDailyStat.deleteMany({
          tenantId: tid,
          source,
          date: { $gte: from, $lte: to },
          $nor: rows.length ? rows.map(({ date, currency }) => ({ date, currency })) : [{ _id: null }],
        });
        results.push({ source, from, to, rows: rows.length });
      } catch (error) {
        errors.push(Object.assign(error instanceof Error ? error : new Error(String(error)), { source }));
      }
    }
    if (errors.length) {
      throw new AggregateError(errors, `Finance source aggregation failed: ${errors.map(e => e.source).join(', ')}`);
    }
    return results;
  });
}

/**
 * Stored finance-source rows of one tenant, as reported (module currency, no merge). Finance consumers
 * read them merged with the custodial rows through `loadFinanceDailyRows` (services/financeDailyRows.js).
 * @param {{ tenantId: string, from: string, to: string, source?: string }} query
 */
export async function getTenantModuleDailyStats({ tenantId, from, to, source } = {}) {
  return TenantModuleDailyStat.find({
    tenantId: new mongoose.Types.ObjectId(tenantId),
    date: { $gte: from, $lte: to },
    ...(source ? { source } : {}),
  }).sort({ date: 1, source: 1, currency: 1 }).lean();
}

// Partner view: explicit fields only (zero PII) and small-cell suppression below 5 active players (§4.3.6, G-6).
// Product module figures are included through the shared merge (services/financeDailyRows.js); a day a
// module reported for also carries its fee revenue (operator income, not GGR).
export async function getPartnerDailyMetrics({ tenantId, from, to }) {
  const { rows } = await loadFinanceDailyRows({
    tenantIds: [new mongoose.Types.ObjectId(tenantId)],
    from,
    to,
    sort: { date: 1 },
  });

  return rows.map((row) => ({
    date: row.date,
    brandId: row.brandId,
    currency: row.currency,
    casinoTurnover: row.casinoTurnover,
    casinoGgr: row.casinoGgr,
    sportsTurnover: row.sportsTurnover,
    sportsGgrRealized: row.sportsGgrRealized,
    bonusCost: row.bonusCost,
    chargebacks: row.chargebacks ?? 0,
    chargebackCount: row.chargebackCount ?? 0,
    providerFees: row.providerFees ?? 0,
    deposits: row.deposits,
    withdrawals: row.withdrawals,
    activePlayers: row.activePlayers < 5 ? '<5' : String(row.activePlayers),
    newPlayers: row.newPlayers,
    depositors: row.depositors,
    ftd: row.ftd,
    ...(row.feeRevenue !== undefined ? { feeRevenue: row.feeRevenue, feeRevenueCount: row.feeRevenueCount } : {}),
  }));
}
