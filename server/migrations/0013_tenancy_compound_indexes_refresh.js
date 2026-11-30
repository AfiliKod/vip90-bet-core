import { buildCompoundIndexes } from '../src/tenancy/indexBuilder.js';

/**
 * T10.7: build the tenant compound indexes registered after an install ran G4.
 *
 * G4 (`tenancy-003-compound-indexes`, 0006) builds every index registered at the time it runs and
 * is then recorded, so an index registered by a later release never reaches an install that
 * upgraded earlier: on a 1.5.x production snapshot (L2) the decision log's indexes
 * (`compliancedecisions.tenant_*`, T2.3) were missing in single mode, where 0011 defers. This
 * runs the same online builder again in both modes: missing indexes are created with
 * `createIndex` (background), existing ones (by name or key) are kept, nothing is dropped.
 * Idempotent.
 */
export default {
  name: 'tenancy-007-compound-indexes-refresh',
  version: '1.6.0',
  description: 'T10.7: build tenant compound indexes registered after the install ran G4 (online, never drops)',
  async up() {
    await buildCompoundIndexes({ background: true });
  },
};
