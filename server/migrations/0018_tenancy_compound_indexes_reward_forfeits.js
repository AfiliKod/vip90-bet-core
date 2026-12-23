import { buildCompoundIndexes } from '../src/tenancy/indexBuilder.js';

/**
 * Build the tenant compound index registered after 0017 on installs that had already recorded it:
 * `RewardPayout.tenant_forfeitedAt` (promotion bonuses a product module reported as forfeited, read by
 * the tenant daily figures per day). A recorded migration never runs again, so those installs would keep
 * only the schema's global `forfeitedAt` index. Same online builder as 0006/0013/0016/0017, in both modes:
 * missing indexes are created with `createIndex` (background), existing ones (by name or key) are kept,
 * nothing is dropped. Idempotent.
 */
export default {
  name: 'tenancy-012-compound-indexes-reward-forfeits',
  version: '2.0.0',
  description: 'Build tenant compound indexes registered after 0017 (reward payout forfeits; online, never drops)',
  async up() {
    await buildCompoundIndexes({ background: true });
  },
};
