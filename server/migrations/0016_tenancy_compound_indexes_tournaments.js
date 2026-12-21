import { buildCompoundIndexes } from '../src/tenancy/indexBuilder.js';

/**
 * Build the tenant compound indexes of the models that arrived with CORE 1.10 (tournaments:
 * `Tournament`, `TournamentEntry`) on installs that had already recorded 0013
 * (`tenancy-007-compound-indexes-refresh`): a recorded migration never runs again, so those
 * installs would keep only the schema's global indexes. Same online builder as 0006/0013, in
 * both modes: missing indexes are created with `createIndex` (background), existing ones (by
 * name or key) are kept, nothing is dropped. Idempotent.
 */
export default {
  name: 'tenancy-010-compound-indexes-tournaments',
  version: '2.0.0',
  description: 'Build tenant compound indexes registered after 0013 (tournaments; online, never drops)',
  async up() {
    await buildCompoundIndexes({ background: true });
  },
};
