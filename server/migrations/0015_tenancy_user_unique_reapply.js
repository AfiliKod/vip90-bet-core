import { getTenancyMode } from '../src/config/tenancy.js';
import userUniquePerTenant from './0010_tenancy_user_unique_per_tenant.js';

/**
 * Repair for multi-mode installs that ran `scripts/platform-bootstrap.mjs` after migration 0010
 * (`tenancy-006-user-unique-per-tenant`). The CLI loaded `.env` after its model imports, so it compiled `User`
 * in single mode and Mongoose autoIndex rebuilt the global identity uniques (`username_1`, `email_1`,
 * `walletAddress_1`, …) that 0010 had dropped: the same wallet or e-mail then failed with E11000 at a second
 * tenant. This runs 0010 again (verify the tenant compounds, drop only single-field identity uniques);
 * idempotent, and a no-op where nothing was rebuilt.
 */
export default {
  name: 'tenancy-009-user-unique-reapply',
  version: '1.6.0',
  description: 'Multi mode: drop global User identity uniques rebuilt by the bootstrap CLI after 0010 (re-runs 0010)',
  deferredReason() {
    return getTenancyMode() !== 'multi' ? 'multi mode only (TENANCY_MODE=multi)' : null;
  },
  async up() {
    if (getTenancyMode() !== 'multi') return { deferred: true };
    return userUniquePerTenant.up();
  },
};
