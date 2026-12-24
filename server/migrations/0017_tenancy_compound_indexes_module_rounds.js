import { buildCompoundIndexes } from '../src/tenancy/indexBuilder.js';

/**
 * Build the tenant compound indexes of models registered after 0016 on installs that had already
 * recorded it: `ModuleCasinoRound` (product module rounds scored by tournaments; its
 * `tenant_module_roundId_uniq` index is what makes a repeated round report write nothing) and
 * `RewardPayout` (reward payouts to product modules, `tenant_idempotencyKey_uniq`). A recorded
 * migration never runs again, so those installs would keep only the schemas' global indexes.
 * Same online builder as 0006/0013/0016, in both modes: missing indexes are created with
 * `createIndex` (background), existing ones (by name or key) are kept, nothing is dropped.
 * Idempotent.
 */
export default {
  name: 'tenancy-011-compound-indexes-module-rounds',
  version: '2.0.0',
  description: 'Build tenant compound indexes registered after 0016 (module rounds, reward payouts; online, never drops)',
  async up() {
    await buildCompoundIndexes({ background: true });
  },
};
