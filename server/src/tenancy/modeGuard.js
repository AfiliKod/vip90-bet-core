import mongoose from 'mongoose';
import { getTenancyMode } from '../config/tenancy.js';

/**
 * Refuse to boot a single-mode process against a multi-tenant database.
 *
 * In single mode `User` is compiled with the legacy global unique indexes; on a
 * database that holds several tenants, Mongoose autoIndex would recreate them and
 * silently undo the per-tenant uniqueness of migration 0010
 * (`tenancy-006-user-unique-per-tenant`). The tenant count is read through the raw
 * driver so the guard itself compiles no model and triggers no index work.
 *
 * @param {{ connection?: mongoose.Connection, mode?: 'single'|'multi' }} [options]
 *   Connection and mode overrides (tests); defaults to the global connection and
 *   `TENANCY_MODE`.
 * @returns {Promise<void>}
 * @throws {Error} `code = 'TENANCY_MODE_MISMATCH'` when single mode finds more than
 *   one live (not `closed`) tenant.
 */
export async function assertTenancyModeMatchesDatabase({ connection = mongoose.connection, mode = getTenancyMode() } = {}) {
  if (mode !== 'single') return;
  // Tenant.status enum: provisioning | active | suspended | closed.
  const live = await connection.db.collection('tenants').countDocuments({ status: { $ne: 'closed' } });
  if (live > 1) {
    const error = new Error(
      `TENANCY_MODE_MISMATCH: the database holds ${live} live tenants; start this process with TENANCY_MODE=multi`
    );
    error.code = 'TENANCY_MODE_MISMATCH';
    throw error;
  }
}
