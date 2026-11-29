import Setting from '../models/Setting.js';
import Currency from '../models/Currency.js';
import { CURRENCY_DEFINITIONS } from '../currency/registry.js';

/**
 * Platform table that maps a product module's row currency (for example a token symbol) to a CORE
 * reporting currency, so module figures can join CORE's NGR, revenue share, billing, reports and
 * partner metrics. Data-driven: one platform `Setting` row per module currency,
 * `{ scope: 'platform', tenantId: null, brandId: null, key: 'finance.moduleCurrency.<symbol>' }` whose
 * `value` is the JSON `{ "currency": "<CORE code>", "rate": <number> }` (`amount × rate` in the CORE
 * currency). The CORE currency list itself is `CURRENCY_DEFINITIONS` plus the `Currency` collection
 * (Settings → Currencies); its codes are upper case, so case-sensitive symbols live here instead.
 *
 * A module currency that is a CORE currency is used as is. One that is neither a CORE currency nor
 * validly mapped is never converted: its rows are left out of every total and reported as a warning.
 */
export const MODULE_CURRENCY_KEY_PREFIX = 'finance.moduleCurrency.';

const SYMBOL_RE = /^[A-Za-z0-9._-]{1,16}$/;
const CODE_RE = /^[A-Z]{3}$/;

/** CORE currency codes: the built-in definitions plus every Currencies-tab code. */
export async function listCoreCurrencyCodes() {
  const stored = await Currency.find({}).select('code').lean();
  return new Set([...CURRENCY_DEFINITIONS.map((c) => c.code), ...stored.map((c) => c.code)]);
}

/**
 * Validate one stored mapping value against the CORE currency list.
 * @returns {{ currency: string, rate: number } | { error: string }}
 */
export function parseModuleCurrencyMapping(raw, coreCodes) {
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return { error: 'value is not JSON' };
  }
  if (!parsed || typeof parsed !== 'object') return { error: 'value must be an object' };
  const { currency, rate } = parsed;
  if (typeof currency !== 'string' || !CODE_RE.test(currency)) return { error: 'currency must be a three-letter code' };
  if (!coreCodes.has(currency)) return { error: `currency ${currency} is not a CORE currency` };
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) return { error: 'rate must be a positive number' };
  return { currency, rate };
}

/**
 * Read the platform table.
 * @returns {Promise<{ coreCodes: Set<string>, mappings: Map<string, { currency: string, rate: number }>, invalid: Map<string, string> }>}
 *   `invalid`: module currencies whose stored mapping is unusable, with the reason.
 */
export async function loadModuleCurrencyMap() {
  const [coreCodes, rows] = await Promise.all([
    listCoreCurrencyCodes(),
    Setting.find({
      scope: 'platform',
      tenantId: null,
      key: { $regex: `^${MODULE_CURRENCY_KEY_PREFIX.replace(/\./g, '\\.')}` },
    }).select('key value').lean(),
  ]);
  const mappings = new Map();
  const invalid = new Map();
  for (const row of rows) {
    const symbol = row.key.slice(MODULE_CURRENCY_KEY_PREFIX.length);
    if (!SYMBOL_RE.test(symbol)) continue;
    const parsed = parseModuleCurrencyMapping(row.value, coreCodes);
    if (parsed.error) invalid.set(symbol, parsed.error);
    else mappings.set(symbol, parsed);
  }
  return { coreCodes, mappings, invalid };
}

/**
 * Insert the given mappings where the platform table has no row for the symbol yet. Existing rows,
 * including ones an operator edited, are never changed. Idempotent.
 * @param {Record<string, { currency: string, rate: number }>} entries
 * @returns {Promise<string[]>} the symbols inserted by this call
 */
export async function seedModuleCurrencyMappings(entries) {
  const inserted = [];
  for (const [symbol, mapping] of Object.entries(entries)) {
    if (!SYMBOL_RE.test(symbol)) throw new TypeError(`Invalid module currency symbol ${symbol}`);
    const key = `${MODULE_CURRENCY_KEY_PREFIX}${symbol}`;
    const result = await Setting.updateOne(
      { scope: 'platform', tenantId: null, brandId: null, key },
      { $setOnInsert: { scope: 'platform', tenantId: null, brandId: null, key, value: JSON.stringify(mapping) } },
      { upsert: true },
    );
    if (result.upsertedCount) inserted.push(symbol);
  }
  return inserted;
}
