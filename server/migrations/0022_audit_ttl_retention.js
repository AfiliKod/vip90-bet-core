import { getTenancyMode } from '../src/config/tenancy.js';
import { alignAuditTtlIndexes } from '../src/config/auditRetention.js';

/**
 * Align the `createdAt` TTL of `auditlogs` and `adminactions` with the configured audit retention
 * (`config/auditRetention.js`: `AUDIT_RETENTION_DAYS`, at least 1825 days in multi mode, 365 in single mode by
 * default).
 *
 * MongoDB keeps the TTL an index was built with: on a database that predates the setting the audit indexes kept
 * 365 days, so audit rows were deleted after a year whatever `AUDIT_RETENTION_DAYS` said. The live TTL is changed
 * with `collMod` (no rebuild). It is lengthened always and shortened only when `AUDIT_RETENTION_DAYS` is set
 * explicitly. Multi mode only: there the retention is at least five years (K24) and an install usually arrives from
 * single mode, where a migration recorded once would never see the switch. Single mode defers; every server start
 * (either mode) runs the same alignment, so a later change of the setting follows without another migration.
 * Idempotent; online.
 */
export default {
  name: 'tenancy-015-audit-ttl-retention',
  version: '2.0.1',
  description: 'Align the auditlogs / adminactions TTL with AUDIT_RETENTION_DAYS (collMod)',
  deferredReason() {
    return getTenancyMode() !== 'multi' ? 'multi mode only (TENANCY_MODE=multi); single mode aligns at server start' : null;
  },
  async up() {
    if (getTenancyMode() !== 'multi') return { deferred: true };
    const { default: mongoose } = await import('mongoose');
    return alignAuditTtlIndexes(mongoose.connection.db);
  },
};
