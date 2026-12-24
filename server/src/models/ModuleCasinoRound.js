import mongoose from 'mongoose';
import { defineTenantModel } from '../tenancy/models.js';
import { registerTenantIndexes } from '../tenancy/indexRegistry.js';

/**
 * A settled casino round played on a product module (for example a noncustodial module's channel
 * round), reported to CORE by the module through `recordModuleCasinoRound`
 * (`services/tournaments/moduleRounds.js`) so CORE tournaments can score it. CORE's own casino rounds
 * (`CasinoRound`) carry a platform balance; these do not, and nothing here moves money.
 *
 * `(module, roundId)` is unique per tenant: a module that reports the same round again (a retried
 * callback, a replay after a restart) writes nothing, so a round scores once.
 *
 * `stake` and `win` are major units of `currency`, the module's own currency code (for example its
 * token symbol). Tournament scoring counts a row in a tournament's currency directly, or through the
 * platform module currency table (`services/moduleCurrencyMap.js`) when the code is mapped to it.
 */
const schema = new mongoose.Schema({
  tenantId:  { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: false, index: true, immutable: true },
  module:    { type: String, required: true, immutable: true },
  roundId:   { type: String, required: true, immutable: true },
  userId:    { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  gameId:    { type: String, default: '', immutable: true },
  stake:     { type: Number, required: true, min: 0, immutable: true },
  win:       { type: Number, default: 0, min: 0, immutable: true },
  currency:  { type: String, required: true, trim: true, immutable: true },
  settledAt: { type: Date, required: true, immutable: true },
}, { timestamps: { createdAt: true, updatedAt: false } });

schema.index({ module: 1, roundId: 1 });
schema.index({ userId: 1, settledAt: -1 });

registerTenantIndexes('ModuleCasinoRound', [
  { keys: { tenantId: 1, module: 1, roundId: 1 }, options: { unique: true, name: 'tenant_module_roundId_uniq' } },
  { keys: { tenantId: 1, userId: 1, settledAt: -1 }, options: { name: 'tenant_userId_settledAt' } },
]);

export default defineTenantModel('ModuleCasinoRound', schema);
