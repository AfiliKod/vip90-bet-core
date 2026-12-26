/**
 * Display helpers for ledger rows from GET /api/users/me/transactions.
 * Purely presentational: amounts and signs come from the server record
 * (`amount`, `type`, `status`); nothing is recomputed here.
 */
const CREDIT_TYPES = new Set([
  'deposit', 'win', 'bonus', 'refund', 'crypto_deposit', 'casino_return', 'bonus_conversion', 'referral_commission',
  'agent_transfer_in', 'agent_commission', 'tip_received', 'rain', 'cashback', 'deposit_refund', 'casino_win',
  'casino_cancel', 'tournament_prize', 'tournament_refund',
]);
const DEBIT_TYPES = new Set([
  'withdraw', 'bet', 'crypto_withdraw', 'bonus_forfeit', 'agent_transfer_out', 'tip_sent', 'chargeback',
  'casino_bet', 'tournament_entry',
]);

/** 'credit' | 'debit' | 'neutral' — admin adjustments and reversals follow the sign of `amount`. */
export function txDirection(tx) {
  if (CREDIT_TYPES.has(tx?.type)) return 'credit';
  if (DEBIT_TYPES.has(tx?.type)) return 'debit';
  const n = Number(tx?.amount);
  if (Number.isFinite(n) && n !== 0) return n > 0 ? 'credit' : 'debit';
  return 'neutral';
}

/** i18n key for a transaction type; unknown types fall back to a generic label. */
export function txTypeKey(type) {
  const known = [
    'deposit', 'withdraw', 'bet', 'win', 'bonus', 'refund', 'admin_adjustment', 'casino_bet', 'casino_win', 'reversal',
  ];
  if (!known.includes(type)) return 'account.tx.type.other';
  return `account.tx.type.${type.replace(/_([a-z])/g, (_, c) => c.toUpperCase())}`;
}

export function txStatusTone(status) {
  if (status === 'completed') return 'success';
  if (status === 'failed' || status === 'rejected') return 'danger';
  return 'warning';
}

/** Absolute value for display; the sign is rendered separately as +/−. */
export function txAbsAmount(tx) {
  const n = Number(tx?.amount);
  return Number.isFinite(n) ? Math.abs(n) : 0;
}
