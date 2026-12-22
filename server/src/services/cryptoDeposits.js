import mongoose from 'mongoose';
import CryptoDeposit from '../models/CryptoDeposit.js';
import { adjustBalance, createTransaction, isDuplicateTransaction } from './ledger.js';
import { updateDailyStats } from './responsibleGaming.js';
import { withTransactionRetry } from '../utils/transactionRetry.js';
import { createError } from '../middleware/error.js';

/**
 * Crediting a custodial USDT deposit, and the staff flow for deposits held by wallet screening.
 *
 * `creditCryptoDeposit` is the one ledger path of a crypto deposit credit: the automatic credit of
 * `POST /api/crypto/check-deposit` and the release of a screening hold both write it. The ledger row
 * carries the idempotency key `crypto_deposit_<txHash>`, so one on-chain transfer can be credited at
 * most once whichever path reaches it (inside a transaction a second row with that key aborts it).
 */

/** The ledger key of a credited deposit: one per on-chain transfer. */
export const depositLedgerKey = (txHash) => `crypto_deposit_${txHash}`;

/**
 * Credit one deposit to the player's balance and write its ledger row, inside the caller's transaction.
 * @param {{ userId, txHash: string, usdtAmount: number, amount: number, depositId, note?: string,
 *   createdBy?: any, source?: string }} deposit
 * @param {{ session: import('mongoose').ClientSession }} options
 * @returns {Promise<null | { balanceBefore: number, balanceAfter: number, transaction }>} null: no such player
 */
export async function creditCryptoDeposit(deposit, { session }) {
  const { userId, txHash, usdtAmount, amount, depositId } = deposit;
  const adjusted = await adjustBalance(userId, amount, { session });
  if (!adjusted) return null;
  const { transaction } = await createTransaction({
    userId: adjusted.doc._id,
    type: 'crypto_deposit',
    amount,
    balanceBefore: adjusted.balanceBefore,
    balanceAfter: adjusted.balanceAfter,
    note: deposit.note ?? `USDT TRC20 ${Number(usdtAmount).toFixed(2)} USDT (tx: ${txHash.slice(0, 12)}...)`,
    status: 'completed',
    cryptoDepositId: depositId,
    idempotencyKey: depositLedgerKey(txHash),
    source: deposit.source ?? 'system',
    ...(deposit.createdBy ? { createdBy: deposit.createdBy } : {}),
  }, { session });
  return { balanceBefore: adjusted.balanceBefore, balanceAfter: adjusted.balanceAfter, transaction };
}

// ── Screening holds ──────────────────────────────────────────────────────────

export const SCREENING_HOLD_STATES = ['held', 'released', 'returned'];

/** Query of one hold state (a released hold is a credited deposit with a `released` review). */
export function screeningHoldQuery(state) {
  if (state === 'held') return { status: 'screening_held' };
  if (state === 'released') return { status: 'credited', 'screeningReview.decision': 'released' };
  if (state === 'returned') return { status: 'returned' };
  throw createError(400, 'VALIDATION_ERROR', 'Unknown screening hold state');
}

/** Hold state of a deposit, or null when it never was held. */
export function screeningHoldState(deposit) {
  if (deposit.status === 'screening_held') return 'held';
  if (deposit.screeningReview?.decision === 'released' && deposit.status === 'credited') return 'released';
  if (deposit.status === 'returned') return 'returned';
  return null;
}

export function screeningHoldView(d) {
  const user = d.userId && typeof d.userId === 'object' && 'username' in d.userId ? d.userId : null;
  return {
    id: String(d._id),
    userId: String(user ? user._id : d.userId),
    username: user?.username ?? null,
    email: user?.email ?? null,
    txHash: d.txHash,
    fromAddress: d.fromAddress || '',
    toAddress: d.toAddress,
    usdtAmount: d.usdtAmount,
    amount: d.creditedTRY,
    currency: d.currency,
    state: screeningHoldState(d),
    review: d.screeningReview ? {
      decision: d.screeningReview.decision,
      reason: d.screeningReview.reason || '',
      by: d.screeningReview.by ? String(d.screeningReview.by) : null,
      at: d.screeningReview.at,
      transactionId: d.screeningReview.transactionId ? String(d.screeningReview.transactionId) : null,
    } : null,
    creditedAt: d.creditedAt,
    createdAt: d.createdAt,
  };
}

/**
 * The tenant's screening holds in one state, newest first, plus the count of every state.
 * @param {object} scope `tenantFilter(req)`: the request tenant in multi mode, `{}` in single mode
 */
export async function listScreeningHolds(scope, { state = 'held', page = 1, limit = 50 } = {}) {
  const filter = { ...scope, ...screeningHoldQuery(state) };
  const [rows, total, ...counts] = await Promise.all([
    CryptoDeposit.find(filter).populate('userId', 'username email')
      .sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    CryptoDeposit.countDocuments(filter),
    ...SCREENING_HOLD_STATES.map((s) => CryptoDeposit.countDocuments({ ...scope, ...screeningHoldQuery(s) })),
  ]);
  return {
    holds: rows.map(screeningHoldView),
    total,
    page,
    limit,
    counts: Object.fromEntries(SCREENING_HOLD_STATES.map((s, i) => [s, counts[i]])),
  };
}

function resolvedError(state) {
  return createError(409, 'SCREENING_HOLD_RESOLVED', `This deposit was already ${state}`);
}

async function findHold(scope, id, session = null) {
  if (!mongoose.isValidObjectId(id)) return null;
  return CryptoDeposit.findOne({ ...scope, _id: id }).session(session);
}

/**
 * Release a held deposit: credit it as a normal deposit (`creditCryptoDeposit`). Idempotent: a deposit this
 * flow already released answers the first result again (`duplicate: true`); a returned one answers 409.
 * The `held → credited` claim, the balance credit and the ledger row commit together, so two releases (or a
 * release and a return) racing on one deposit settle on exactly one outcome.
 * @param {object} scope `tenantFilter(req)`
 * @param {string} id deposit id
 * @param {{ actorId, note?: string }} actor
 */
export async function releaseScreeningHold(scope, id, { actorId, note = '' }) {
  const session = await mongoose.startSession();
  let result;
  try {
    result = await withTransactionRetry(session, async () => {
      const current = await findHold(scope, id, session);
      if (!current) throw createError(404, 'NOT_FOUND', 'Held deposit not found');
      const state = screeningHoldState(current);
      if (state === 'released') return { deposit: current, duplicate: true };
      if (state === 'returned') throw resolvedError('returned');
      if (state !== 'held') throw createError(409, 'NOT_SCREENING_HELD', 'This deposit is not held by wallet screening');

      const at = new Date();
      const claimed = await CryptoDeposit.findOneAndUpdate(
        { ...scope, _id: current._id, status: 'screening_held' },
        { $set: {
          status: 'credited',
          creditedAt: at,
          screeningReview: { decision: 'released', reason: String(note || '').slice(0, 500), by: actorId ?? null, at },
        } },
        { new: true, session },
      );
      if (!claimed) throw resolvedError('resolved'); // a concurrent writer surfaces as a retried write conflict first

      const credited = await creditCryptoDeposit({
        userId: claimed.userId,
        txHash: claimed.txHash,
        usdtAmount: claimed.usdtAmount,
        amount: claimed.creditedTRY,
        depositId: claimed._id,
        note: `USDT TRC20 ${Number(claimed.usdtAmount).toFixed(2)} USDT (tx: ${claimed.txHash.slice(0, 12)}...) — released from screening hold`,
        createdBy: actorId,
        source: 'admin',
      }, { session });
      if (!credited) throw createError(404, 'NOT_FOUND', 'Player not found');
      claimed.screeningReview.transactionId = credited.transaction._id;
      await claimed.save({ session });
      return { deposit: claimed, duplicate: false, balanceAfter: credited.balanceAfter };
    });
  } catch (e) {
    if (isDuplicateTransaction(e)) throw createError(409, 'DUPLICATE_TRANSACTION', 'This transfer is already credited');
    throw e;
  } finally {
    await session.endSession();
  }
  if (!result.duplicate) {
    await updateDailyStats(result.deposit.userId, 'deposit', result.deposit.creditedTRY).catch((e) => {
      console.error('[RG] updateDailyStats (screening hold release) failed:', e.message);
    });
  }
  return result;
}

/**
 * Return (refuse) a held deposit: it is never credited; the reason is kept with it. Sending the USDT back
 * on chain is the operator's own step outside the platform. Idempotent: a deposit already returned answers
 * the first result again (`duplicate: true`); a released one answers 409.
 * @param {object} scope `tenantFilter(req)`
 * @param {string} id deposit id
 * @param {{ actorId, reason: string }} actor
 */
export async function returnScreeningHold(scope, id, { actorId, reason }) {
  const at = new Date();
  const claimed = mongoose.isValidObjectId(id) ? await CryptoDeposit.findOneAndUpdate(
    { ...scope, _id: id, status: 'screening_held' },
    { $set: { status: 'returned', screeningReview: { decision: 'returned', reason: String(reason).slice(0, 500), by: actorId ?? null, at } } },
    { new: true },
  ) : null;
  if (claimed) return { deposit: claimed, duplicate: false };
  const current = await findHold(scope, id);
  if (!current) throw createError(404, 'NOT_FOUND', 'Held deposit not found');
  const state = screeningHoldState(current);
  if (state === 'returned') return { deposit: current, duplicate: true };
  if (state === 'released') throw resolvedError('released');
  throw createError(409, 'NOT_SCREENING_HELD', 'This deposit is not held by wallet screening');
}
