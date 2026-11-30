import { getTenancyMode } from '../src/config/tenancy.js';

/**
 * T7.3: seed the platform table that maps product module row currencies (token symbols) to a CORE
 * reporting currency (`finance.moduleCurrency.<symbol>` platform settings, see
 * server/src/services/moduleCurrencyMap.js). Dollar stablecoins map 1:1 to USD.
 *
 * Multi mode only: platform settings, billing and platform reports exist only in a multi-operator
 * installation. Deferring keeps this migration pending so a later switch to multi mode applies it.
 * Idempotent: a symbol that already has a row (including an operator-edited one) is left untouched.
 */
export const SEED_MODULE_CURRENCY_MAPPINGS = Object.freeze({
  tUSD: Object.freeze({ currency: 'USD', rate: 1 }),
  USDC: Object.freeze({ currency: 'USD', rate: 1 }),
});

export default {
  name: 'finance-001-module-currency-map',
  version: '1.6.0',
  description: 'T7.3: seed the platform module currency to reporting currency table',
  /** List mode (`migrate.js --list`): why `up()` would defer now, or null. */
  deferredReason() {
    return getTenancyMode() !== 'multi' ? 'multi mode only (TENANCY_MODE=multi)' : null;
  },
  async up() {
    if (getTenancyMode() !== 'multi') return { deferred: true };
    const { seedModuleCurrencyMappings } = await import('../src/services/moduleCurrencyMap.js');
    return { seeded: await seedModuleCurrencyMappings(SEED_MODULE_CURRENCY_MAPPINGS) };
  },
};
