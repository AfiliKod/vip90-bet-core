import RewardPayout from '../models/RewardPayout.js';
import User from '../models/User.js';
import { adjustBalance, createTransaction } from './ledger.js';
import { createError } from '../middleware/error.js';
import { extensions } from '../extensions/index.js';

/**
 * The one path every CORE reward credit takes (tournament prize, tournament entry-fee refund, promotion
 * bonus), docs/product/13-product-module-api.md#reward-payouts.
 *
 * - **Custodial tenant** (every tenant without a noncustodial product module): the platform balance is
 *   credited and one ledger row is written, in the caller's transaction, exactly as before.
 * - **Noncustodial tenant** whose module declares `rewardPayout`: nothing touches the balance. A
 *   `RewardPayout` row is written in the caller's transaction (same idempotency key the ledger row would
 *   have had); after the commit the caller delivers it to the hook (`deliverRewardPayouts`). A hook that
 *   throws leaves the row `failed` with the error and a retry time; the reward-payout job, or an admin
 *   retry, delivers it again. The hook receives the same key every time, so it must treat a repeat as a
 *   no-op; CORE never writes a second row for one key.
 * - **Noncustodial tenant without the hook**: the credit is refused (`409 REWARD_PAYOUT_UNAVAILABLE`), so
 *   CORE never fills a platform balance its player cannot use.
 */

/** A delivery that has not answered for this long is claimed again (the process died meanwhile). */
export const DELIVERY_LEASE_MS = 2 * 60_000;
/** Retry back-off after a failed delivery: 1 min, doubling, at most 1 hour. */
export function retryDelayMs(attempts) {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 60 * 60_000);
}

/**
 * Where this tenant's rewards go; resolve it before the caller's transaction starts.
 * @param {{ tenantId?: string|null, registry?: object }} [options] default: the current tenant
 */
export async function resolveRewardRoute({ tenantId, registry = extensions } = {}) {
  return tenantId === undefined ? registry.rewardPayoutRoute() : registry.rewardPayoutRoute(tenantId);
}

export const isNoncustodialRoute = (route) => route?.mode === 'noncustodial';

function unavailable() {
  return createError(409, 'REWARD_PAYOUT_UNAVAILABLE', 'Rewards cannot be paid out for this operator');
}

/**
 * Credit one reward inside the caller's transaction.
 * @param {object} route `resolveRewardRoute()`
 * @param {{ userId, amount: number, currency: string, kind: string, idempotencyKey: string,
 *   source: { type: string, id: any }, reason?: string, wagering?: object|null, metadata?: object,
 *   createdBy?: any, ledger: { type: string, note?: string, source?: string, referenceId?: any } }} reward
 *   `ledger` describes the custodial ledger row (unchanged from before this path existed).
 * @param {{ session?: import('mongoose').ClientSession|null }} [options]
 * @returns {Promise<null | { mode: 'custodial', doc, balanceBefore: number, balanceAfter: number }
 *   | { mode: 'noncustodial', payoutId }>} null when the player does not exist
 */
export async function creditReward(route, reward, { session = null } = {}) {
  const { userId, amount, idempotencyKey } = reward;
  if (!isNoncustodialRoute(route)) {
    const adjusted = await adjustBalance(userId, amount, { session });
    if (!adjusted) return null;
    const { ledger } = reward;
    await createTransaction({
      userId: adjusted.doc._id,
      type: ledger.type,
      amount,
      balanceBefore: adjusted.balanceBefore,
      balanceAfter: adjusted.balanceAfter,
      ...(ledger.referenceId !== undefined ? { referenceId: ledger.referenceId } : {}),
      note: ledger.note ?? '',
      idempotencyKey,
      source: ledger.source ?? 'system',
      ...(reward.createdBy ? { createdBy: reward.createdBy } : {}),
      ...(reward.metadata && Object.keys(reward.metadata).length ? { metadata: reward.metadata } : {}),
    }, { session });
    return { mode: 'custodial', ...adjusted };
  }
  if (!route.rewardPayout) throw unavailable();
  if (!(await User.exists({ _id: userId }).session(session))) return null;
  try {
    const [row] = await RewardPayout.create([{
      idempotencyKey,
      userId,
      kind: reward.kind,
      amount,
      currency: reward.currency,
      sourceType: reward.source.type,
      sourceId: reward.source.id,
      reason: reward.reason ?? reward.ledger?.note ?? '',
      wagering: reward.wagering ?? null,
      metadata: reward.metadata ?? {},
      module: route.module,
      createdBy: reward.createdBy ?? null,
    }], { session });
    return { mode: 'noncustodial', payoutId: row._id };
  } catch (e) {
    if (e?.code === 11000) throw createError(409, 'DUPLICATE_TRANSACTION', `Reward already recorded (${idempotencyKey})`);
    throw e;
  }
}

/** The hook's argument: plain values, ids as strings. */
export function payoutPayload(row) {
  return {
    payoutId: String(row._id),
    idempotencyKey: row.idempotencyKey,
    tenantId: row.tenantId ? String(row.tenantId) : null,
    userId: String(row.userId),
    kind: row.kind,
    amount: row.amount,
    currency: row.currency,
    reason: row.reason || '',
    source: { type: row.sourceType, id: String(row.sourceId) },
    wagering: row.wagering ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt,
  };
}

function errorOf(error) {
  return {
    code: typeof error?.code === 'string' ? error.code.slice(0, 64) : 'REWARD_PAYOUT_FAILED',
    message: String(error?.message ?? error).slice(0, 500),
  };
}

/**
 * Deliver one payout to its module's hook: claim it (`pending`/`failed` due, or a `delivering` whose lease
 * ran out), call the hook, then `paid` or `failed` with a retry time. A payout someone else holds, or that
 * is already paid, is left alone.
 * @returns {Promise<{ id: string, status: 'paid'|'failed'|'skipped', error?: object }>}
 */
export async function deliverRewardPayout(id, { now = new Date(), registry = extensions } = {}) {
  const at = new Date(now);
  const row = await RewardPayout.findOneAndUpdate(
    {
      _id: id,
      $or: [
        { status: { $in: ['pending', 'failed'] }, $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: at } }] },
        { status: 'delivering', leaseUntil: { $lte: at } },
      ],
    },
    { $set: { status: 'delivering', leaseUntil: new Date(at.getTime() + DELIVERY_LEASE_MS) }, $inc: { attempts: 1 } },
    { new: true },
  ).lean();
  if (!row) return { id: String(id), status: 'skipped' };
  try {
    const route = await registry.rewardPayoutRoute(row.tenantId ? String(row.tenantId) : undefined);
    if (!isNoncustodialRoute(route) || !route.rewardPayout || route.module !== row.module) throw unavailable();
    const result = await route.rewardPayout(payoutPayload(row));
    await RewardPayout.updateOne(
      { _id: row._id, status: 'delivering' },
      { $set: {
        status: 'paid', paidAt: new Date(), leaseUntil: null, nextAttemptAt: null, lastError: null,
        moduleRef: result?.ref != null ? String(result.ref) : null,
      } },
    );
    return { id: String(row._id), status: 'paid' };
  } catch (error) {
    const lastError = errorOf(error);
    await RewardPayout.updateOne(
      { _id: row._id, status: 'delivering' },
      { $set: { status: 'failed', leaseUntil: null, lastError, nextAttemptAt: new Date(at.getTime() + retryDelayMs(row.attempts)) } },
    );
    console.error(`[reward-payout] ${row._id} (${row.kind}) failed: ${lastError.code} ${lastError.message}`);
    return { id: String(row._id), status: 'failed', error: lastError };
  }
}

/** Deliver payouts just written (after the caller's commit). Never throws: a failure stays retryable. */
export async function deliverRewardPayouts(ids, options = {}) {
  const results = [];
  for (const id of ids) {
    try { results.push(await deliverRewardPayout(id, options)); }
    catch (error) { results.push({ id: String(id), status: 'failed', error: errorOf(error) }); }
  }
  return results;
}

/**
 * Retry the current tenant's due payouts (`failed` past their retry time, `pending` ones left behind by a
 * crash between commit and delivery, `delivering` ones whose lease ran out).
 */
export async function retryDueRewardPayouts({ now = new Date(), limit = 100, registry = extensions } = {}) {
  const at = new Date(now);
  const due = await RewardPayout.find({
    $or: [
      { status: { $in: ['pending', 'failed'] }, $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: at } }] },
      { status: 'delivering', leaseUntil: { $lte: at } },
    ],
  }).sort({ createdAt: 1 }).limit(limit).select('_id').lean();
  return deliverRewardPayouts(due.map((r) => r._id), { now: at, registry });
}

/** Admin "retry now": the payout is due immediately, whatever its back-off. */
export async function retryRewardPayoutNow(id, { now = new Date(), registry = extensions } = {}) {
  const row = await RewardPayout.findOneAndUpdate(
    { _id: id, status: { $in: ['pending', 'failed'] } },
    { $set: { nextAttemptAt: null } },
    { new: true },
  ).lean();
  if (!row) return null;
  return deliverRewardPayout(row._id, { now, registry });
}

/**
 * A module reports that a promotion bonus it took (`promotion_bonus`, `paid`) was forfeited: the player did
 * not meet the wagering before the deadline, so the bonus never reached them. The current tenant's payout of
 * that key is marked once (`forfeitedAt`, `forfeitedAmount` = the payout amount); the tenant daily figures
 * then subtract it from the reward cost on the day CORE recorded it, the way a custodial `bonus_forfeit` row
 * is subtracted. A repeated report, a key of another tenant, an unpaid payout or a prize/refund changes
 * nothing. Module API (docs/product/13-product-module-api.md § Reward payouts).
 * @param {{ idempotencyKey: string, at?: Date }} report
 * @returns {Promise<{ recorded: boolean, amount?: number }>}
 */
export async function recordRewardPayoutForfeit({ idempotencyKey, at = new Date() } = {}) {
  if (typeof idempotencyKey !== 'string' || !idempotencyKey) {
    throw createError(400, 'INVALID_FORFEIT', 'A forfeit names the payout idempotency key');
  }
  const row = await RewardPayout.findOne({ idempotencyKey, kind: 'promotion_bonus', status: 'paid', forfeitedAt: null })
    .select('_id amount').lean();
  if (!row) return { recorded: false };
  const updated = await RewardPayout.updateOne(
    { _id: row._id, forfeitedAt: null },
    { $set: { forfeitedAt: new Date(at), forfeitedAmount: row.amount } },
  );
  return updated.modifiedCount ? { recorded: true, amount: row.amount } : { recorded: false };
}
