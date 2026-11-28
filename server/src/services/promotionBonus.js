// How much a promotion credits on claim.
//
// A deposit-match promotion (type `welcome`) pays a share of the player's first
// completed deposit, capped at the promotion `amount`; without a deposit it
// cannot be claimed. Every other type credits its fixed `amount`.
import Transaction from '../models/Transaction.js';
import { createError } from '../middleware/error.js';

export const DEPOSIT_MATCH_TYPES = new Set(['welcome']);
export const DEFAULT_MATCH_PERCENT = 100;

export function requiresDeposit(promo) {
  return DEPOSIT_MATCH_TYPES.has(promo?.type);
}

export function matchPercentOf(promo) {
  const p = Number(promo?.matchPercent);
  return Number.isFinite(p) && p > 0 ? p : DEFAULT_MATCH_PERCENT;
}

// Bonus for a deposit-match promotion: depositAmount * matchPercent / 100,
// capped at promo.amount, rounded to cents.
export function depositMatchBonus(promo, depositAmount) {
  const deposit = Number(depositAmount);
  if (!Number.isFinite(deposit) || deposit <= 0) return 0;
  const raw = (deposit * matchPercentOf(promo)) / 100;
  const cap = Number(promo?.amount);
  const capped = Number.isFinite(cap) && cap >= 0 ? Math.min(raw, cap) : raw;
  return Math.round(capped * 100) / 100;
}

// The player's first completed deposit in the ledger, or null.
export async function firstDeposit(userId, { session } = {}) {
  return Transaction.findOne({ userId, type: 'deposit', status: 'completed', amount: { $gt: 0 } })
    .sort({ createdAt: 1, _id: 1 })
    .select('_id amount createdAt')
    .session(session || null)
    .lean();
}

// Resolves the amount to credit for this claim, or throws DEPOSIT_REQUIRED.
// Returns { amount, depositId? }.
export async function resolveClaimAmount(promo, userId, { session } = {}) {
  if (!requiresDeposit(promo)) return { amount: Number(promo.amount) };
  const deposit = await firstDeposit(userId, { session });
  if (!deposit) {
    throw createError(400, 'DEPOSIT_REQUIRED', 'Bu bonus ilk para yatırma işleminizden sonra kullanılabilir');
  }
  const amount = depositMatchBonus(promo, deposit.amount);
  if (amount <= 0) throw createError(400, 'DEPOSIT_REQUIRED', 'Bu bonus ilk para yatırma işleminizden sonra kullanılabilir');
  return { amount, depositId: deposit._id };
}
