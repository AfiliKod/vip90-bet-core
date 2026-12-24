// Which tournament and promotion editor options a noncustodial tenant gets (docs/product/10-bonus-ve-cevrim.md).
// Such a tenant holds no platform balance: tournaments are free-roll (no entry fee) and deposit bonuses come
// from the product module's own programme, so the deposit-match promotion type is hidden. The server keeps
// refusing both (409 PAID_ENTRY_UNAVAILABLE / DEPOSIT_MATCH_UNAVAILABLE); the admin lists tell the client the
// tenant's mode in `rewards.noncustodial` (server/src/services/rewardRestrictions.js).

/** Promotion types that pay a share of the first deposit (server: services/promotionBonus.js DEPOSIT_MATCH_TYPES). */
export const DEPOSIT_MATCH_TYPES = Object.freeze(['welcome']);

/**
 * The promotion types the editor offers. A noncustodial tenant gets no deposit-match type, except the one an
 * existing promotion already has (it is shown so saving the record does not change it).
 * @param {string[]} types every type id, in display order
 * @param {{ noncustodial?: boolean, currentType?: string|null }} [mode]
 */
export function promotionTypeOptions(types, { noncustodial = false, currentType = null } = {}) {
  if (!noncustodial) return [...types];
  return types.filter((type) => !DEPOSIT_MATCH_TYPES.includes(type) || type === currentType);
}

/** The type a new promotion starts with. */
export function defaultPromotionType(types, { noncustodial = false } = {}) {
  return promotionTypeOptions(types, { noncustodial })[0] ?? types[0];
}

/**
 * Whether the tournament editor shows the entry-fee fields (fee and its pool contribution). A noncustodial
 * tenant's tournaments are free-roll; an existing tournament that already has a fee keeps showing it.
 */
export function showsEntryFeeFields({ noncustodial = false, entryFee = 0 } = {}) {
  return !noncustodial || Number(entryFee) > 0;
}
