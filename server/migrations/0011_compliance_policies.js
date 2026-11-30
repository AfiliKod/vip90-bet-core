import { getTenancyMode } from '../src/config/tenancy.js';

/**
 * T2.3 (ADR D6): seed the shipped compliance policy data — the platform
 * default and every jurisdiction file under server/src/compliance/policies/
 * (Curaçao first) — and build the decision log's tenant indexes.
 *
 * Multi mode only. A single-operator install has no platform or jurisdiction
 * administration; its resolver falls back to the shipped platform default
 * (version 0), which reproduces the pre-resolver behaviour. Deferring keeps
 * this migration pending so a later switch to multi mode applies it.
 * Idempotent: existing catalogue entries and policies are left untouched.
 */
export default {
  name: 'compliance-001-policies',
  version: '1.6.0',
  description: 'T2.3: seed platform default and jurisdiction compliance policies; decision log indexes',
  /** List mode (`migrate.js --list`): why `up()` would defer now, or null. */
  deferredReason() {
    return getTenancyMode() !== 'multi' ? 'multi mode only (TENANCY_MODE=multi)' : null;
  },
  async up() {
    if (getTenancyMode() !== 'multi') return { deferred: true };
    const { buildCompoundIndexes } = await import('../src/tenancy/indexBuilder.js');
    const { seedCompliancePolicies } = await import('../src/compliance/service.js');
    await buildCompoundIndexes({ background: true });
    return { seeded: await seedCompliancePolicies() };
  },
};
