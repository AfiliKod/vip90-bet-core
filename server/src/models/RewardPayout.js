import mongoose from 'mongoose';
import { defineTenantModel } from '../tenancy/models.js';
import { registerTenantIndexes } from '../tenancy/indexRegistry.js';

/**
 * A reward CORE hands to a product module's `rewardPayout` hook instead of crediting the platform
 * balance (a noncustodial tenant: the player's money is not held by the platform). Written in the same
 * Mongo transaction as the event that earns the reward (prize claimed, promotion claimed), then
 * delivered after the commit; a delivery that fails stays here, visible and retried
 * (`services/rewardPayout.js`). Custodial tenants never write this collection: their rewards are
 * ledger rows (`Transaction`), as before.
 *
 * `idempotencyKey` is the key the custodial ledger row would carry (`tournament_prize_<t>_<user>`,
 * `promo_claim_<promo>_<user>`): unique per tenant, and the key the hook receives, so a retried delivery
 * can never pay twice.
 */
export const REWARD_PAYOUT_KINDS = Object.freeze(['tournament_prize', 'tournament_refund', 'promotion_bonus']);
export const REWARD_PAYOUT_STATUSES = Object.freeze(['pending', 'delivering', 'paid', 'failed']);

const schema = new mongoose.Schema({
  tenantId:       { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: false, index: true, immutable: true },
  idempotencyKey: { type: String, required: true, immutable: true },
  userId:         { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  kind:           { type: String, enum: REWARD_PAYOUT_KINDS, required: true, immutable: true },
  /** Major units of `currency` (the tenant's CORE currency at the time of the reward). */
  amount:         { type: Number, required: true, min: 0, immutable: true },
  currency:       { type: String, required: true, immutable: true },
  /** What earned it: `{ type: 'tournament' | 'promotion', id }`. */
  sourceType:     { type: String, required: true, immutable: true },
  sourceId:       { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  reason:         { type: String, default: '' },
  /** Wagering the module must apply before the player may use the reward (promotion bonuses). */
  wagering:       { type: mongoose.Schema.Types.Mixed, default: null },
  metadata:       { type: mongoose.Schema.Types.Mixed, default: {} },
  /** Key of the module whose hook takes it (recorded when written; a delivery goes to the same module). */
  module:         { type: String, required: true },
  status:         { type: String, enum: REWARD_PAYOUT_STATUSES, default: 'pending' },
  attempts:       { type: Number, default: 0 },
  lastError:      { type: { code: String, message: String }, default: null, _id: false },
  nextAttemptAt:  { type: Date, default: null },
  leaseUntil:     { type: Date, default: null },
  /** The module's own reference of the payout (for example the on-chain reward ref). */
  moduleRef:      { type: String, default: null },
  paidAt:         { type: Date, default: null },
  /**
   * A paid `promotion_bonus` the module reports as forfeited (its wagering was not met before the
   * deadline, so the player never received it): `recordRewardPayoutForfeit`. The tenant daily figures
   * subtract `forfeitedAmount` from the reward cost on the day of `forfeitedAt`. Set once.
   */
  forfeitedAt:     { type: Date, default: null },
  forfeitedAmount: { type: Number, default: null, min: 0 },
  createdBy:      { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

schema.index({ status: 1, nextAttemptAt: 1 });
schema.index({ paidAt: 1 });
schema.index({ forfeitedAt: 1 });

registerTenantIndexes('RewardPayout', [
  { keys: { tenantId: 1, idempotencyKey: 1 }, options: { unique: true, name: 'tenant_idempotencyKey_uniq' } },
  { keys: { tenantId: 1, status: 1, nextAttemptAt: 1 }, options: { name: 'tenant_status_nextAttemptAt' } },
  { keys: { tenantId: 1, paidAt: 1 }, options: { name: 'tenant_paidAt' } },
  { keys: { tenantId: 1, forfeitedAt: 1 }, options: { name: 'tenant_forfeitedAt' } },
]);

export default defineTenantModel('RewardPayout', schema);
