import { resolveRewardRoute, isNoncustodialRoute } from './rewardPayout.js';
import { requiresDeposit } from './promotionBonus.js';

/**
 * What a noncustodial tenant's tournaments and promotions cannot do (docs/product/10-bonus-ve-cevrim.md,
 * docs/product/09-bilinen-kisitlar.md). Such a tenant holds no platform balance, so:
 * - a paid tournament entry cannot be debited: tournaments are free-roll (`409 PAID_ENTRY_UNAVAILABLE`
 *   on join, services/tournaments/service.js);
 * - a deposit-match promotion cannot read a first deposit from the platform ledger: deposit bonuses come
 *   from the product module's own programme (`409 DEPOSIT_MATCH_UNAVAILABLE` on claim, controllers/promotions.js).
 * The refusals stay where they are; this module only tells the admin editors which options to hide and which
 * existing records still carry one (listed with a warning, never changed).
 */

/** Tournament statuses whose rules can still reach a player (cancelled and settled ones are history). */
const LIVE_TOURNAMENT_STATUSES = new Set(['draft', 'published', 'finished']);

/** A tournament whose join would debit an entry fee (demo tournaments never do). */
export function chargesEntryFee(tournament) {
  return !tournament?.isDemo && Math.max(0, Number(tournament?.entryFee) || 0) > 0;
}

/** The refusal a noncustodial tenant's player would get for this tournament, or null. */
export function tournamentRestriction(tournament) {
  if (!LIVE_TOURNAMENT_STATUSES.has(tournament?.status)) return null;
  return chargesEntryFee(tournament) ? 'PAID_ENTRY_UNAVAILABLE' : null;
}

/** The refusal a noncustodial tenant's player would get for this promotion, or null. */
export function promotionRestriction(promotion) {
  return requiresDeposit(promotion) ? 'DEPOSIT_MATCH_UNAVAILABLE' : null;
}

/**
 * The `rewards` block of the admin tournament and promotion lists, for the current tenant.
 * Custodial tenant: `{ noncustodial: false, unavailable: [] }`. Noncustodial tenant: every listed record
 * the tenant's players cannot use, `{ id, title, reason }`.
 * @param {Array<object>} items tournaments or promotions (lean or documents)
 * @param {(item: object) => string|null} restrictionOf `tournamentRestriction` or `promotionRestriction`
 * @param {{ route?: object }} [options] a resolved reward route (default: the current tenant's)
 */
export async function rewardRestrictions(items, restrictionOf, { route } = {}) {
  const noncustodial = isNoncustodialRoute(route ?? await resolveRewardRoute());
  if (!noncustodial) return { noncustodial: false, unavailable: [] };
  const unavailable = [];
  for (const item of items) {
    const reason = restrictionOf(item);
    if (reason) unavailable.push({ id: String(item._id ?? item.id), title: item.title ?? '', reason });
  }
  return { noncustodial: true, unavailable };
}
