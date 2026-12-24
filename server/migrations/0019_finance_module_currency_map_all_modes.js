import { SEED_MODULE_CURRENCY_MAPPINGS } from './0012_finance_module_currency_map.js';

/**
 * Seed the platform module currency table (`finance.moduleCurrency.<symbol>`, see
 * server/src/services/moduleCurrencyMap.js) in single mode too.
 *
 * 0012 seeds it in multi mode only, but tournament scoring reads the same table in either mode
 * (`services/tournaments/moduleRounds.js`): a single-operator install with a product module that reports
 * rounds in its own token (the NC module's `tUSD`) could not count them in a `USD` tournament. Same
 * entries and the same seeding function as 0012, in both modes: a symbol that already has a row
 * (0012's, or one an operator edited) is left untouched, so in multi mode after 0012 it inserts nothing,
 * and 0012, still pending in single mode, inserts nothing when the install later switches to multi mode.
 * Idempotent.
 */
export default {
  name: 'finance-002-module-currency-map-all-modes',
  // The release after 2.0.0 (any 2.0.x / 2.x target includes it); also orders it after the 2.0.0 migrations 0016-0018.
  version: '2.0.1',
  description: 'Seed the platform module currency to reporting currency table in single mode too (tUSD/USDC → USD)',
  async up() {
    const { seedModuleCurrencyMappings } = await import('../src/services/moduleCurrencyMap.js');
    return { seeded: await seedModuleCurrencyMappings(SEED_MODULE_CURRENCY_MAPPINGS) };
  },
};
