import mongoose from 'mongoose';
import ModuleCasinoRound from '../../models/ModuleCasinoRound.js';
import { createError } from '../../middleware/error.js';
import { loadModuleCurrencyMap } from '../moduleCurrencyMap.js';

/**
 * Settled casino rounds of product modules, for CORE tournament scoring
 * (docs/product/13-product-module-api.md § Module casino rounds).
 *
 * CORE scores tournaments from recorded play (`scoring.js`). A module whose rounds never reach
 * `CasinoRound` (a noncustodial module settles them off the platform balance) reports each settled
 * round here once it is final; scoring then counts it like a casino round of the same player, inside
 * the same tournament window, currency and `minBet` rules.
 *
 * Runs in the caller's tenant context (the round's operator): the row is tenant-scoped, so a round
 * reported for one tenant never scores in another tenant's tournament. Idempotent on
 * `(module, roundId)`: a repeated report writes nothing and answers `{ recorded: false }`.
 */

const MODULE_RE = /^[a-z0-9][a-z0-9-]*$/;
const CURRENCY_RE = /^[A-Za-z0-9._-]{1,16}$/;
const MAX_ROUND_ID = 200;

function invalid(message) {
  return createError(400, 'INVALID_MODULE_ROUND', message);
}

function amountOf(value, field) {
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw invalid(`${field} must be a non-negative number`);
  return n;
}

/**
 * Record one settled module round.
 * @param {{ module: string, roundId: string, userId: any, gameId?: string, stake: number|string,
 *   win?: number|string, currency: string, settledAt?: Date|string|number }} round
 *   `stake` / `win`: major units of `currency` (the module's own currency code).
 * @returns {Promise<{ recorded: boolean }>} `recorded: false` when the round was already recorded
 */
export async function recordModuleCasinoRound(round) {
  const { module, roundId, userId, gameId = '', currency } = round ?? {};
  if (typeof module !== 'string' || !MODULE_RE.test(module)) throw invalid('module must be a module key');
  if (typeof roundId !== 'string' || !roundId || roundId.length > MAX_ROUND_ID) throw invalid('roundId is required');
  if (!userId || !mongoose.isValidObjectId(String(userId))) throw invalid('userId must be a user id');
  if (typeof currency !== 'string' || !CURRENCY_RE.test(currency)) throw invalid('currency must be a currency code');
  const stake = amountOf(round.stake, 'stake');
  const win = amountOf(round.win ?? 0, 'win');
  const settledAt = round.settledAt == null ? new Date() : new Date(round.settledAt);
  if (Number.isNaN(settledAt.getTime())) throw invalid('settledAt must be a date');

  try {
    const res = await ModuleCasinoRound.updateOne(
      { module, roundId },
      { $setOnInsert: {
        module, roundId, userId: new mongoose.Types.ObjectId(String(userId)), gameId: String(gameId ?? ''),
        stake, win, currency, settledAt,
      } },
      { upsert: true },
    );
    return { recorded: Boolean(res.upsertedCount) };
  } catch (e) {
    // Two reports of the same round at once: the tenant unique index lets one insert win.
    if (e?.code === 11000) return { recorded: false };
    throw e;
  }
}

/**
 * The module currencies that count in a tournament of `currency`, with the rate that converts their
 * amounts into it: the tournament currency itself (rate 1) and every module currency the platform
 * table maps to it (`amount × rate`). The table is read only when the tenant has module rounds.
 * @returns {Promise<{ code: string, rate: number }[]>}
 */
async function countedCurrencies(currency, { loadMap }) {
  const out = [{ code: currency, rate: 1 }];
  const { mappings } = await loadMap();
  for (const [symbol, mapping] of mappings) {
    if (symbol !== currency && mapping.currency === currency) out.push({ code: symbol, rate: mapping.rate });
  }
  return out;
}

/**
 * Scores from module rounds for one chunk of player windows (called by `computeScores`).
 * `wager` sums stakes of at least `minBet` (in the tournament currency); `wins` sums wins.
 * @param {object} t tournament
 * @param {object[]} or `[{ userId, settledAt: { $gte, $lt } }]` — the players' windows
 * @param {(userId: any, value: number) => void} add
 */
export async function addModuleRoundScores(t, or, add, { loadMap = loadModuleCurrencyMap } = {}) {
  if (!or.length || !(await ModuleCasinoRound.exists({}))) return;
  const minBet = Number(t.minBet) || 0;
  for (const { code, rate } of await countedCurrencies(t.currency, { loadMap })) {
    const rows = await ModuleCasinoRound.aggregate([
      { $match: { $or: or, currency: code } },
      { $group: {
        _id: '$userId',
        staked: { $sum: { $cond: [{ $and: [{ $gt: ['$stake', 0] }, { $gte: [{ $multiply: ['$stake', rate] }, minBet] }] }, '$stake', 0] } },
        won: { $sum: { $cond: [{ $gt: ['$win', 0] }, '$win', 0] } },
      } },
    ]);
    for (const r of rows) add(r._id, (t.scoring === 'wager' ? r.staked : r.won) * rate);
  }
}
