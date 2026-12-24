import { getTenancyMode } from '../src/config/tenancy.js';
import { listTenantIndexes } from '../src/tenancy/indexRegistry.js';

/**
 * Multi mode: replace a legacy global unique `settings.key_1` with the non-unique index the multi-mode `Setting`
 * schema declares, once the per-tenant compound unique (`tenant_setting_scope_brand_key_uniq`) exists.
 *
 * `tenancy-005-settings` builds the compound and keeps `key_1` (single mode keeps the global unique by design).
 * On a database that predates tenancy the unique `key_1` then survives the switch to multi mode: Mongoose only logs
 * "Index build failed" for the non-unique definition, and a second tenant cannot save any setting key the first one
 * holds. Deferred in single mode (the global unique stays there) and while the compound unique is missing (it is
 * never dropped without its per-tenant replacement). Idempotent; online.
 */
const KEY = { key: 1 };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function compoundSpecs() {
  const specs = listTenantIndexes().filter((i) => i.modelName === 'Setting' && i.options.unique);
  if (!specs.length) throw new Error('no Setting tenant unique index registered');
  return specs;
}

async function settingIndexes(db) {
  try {
    return await db.collection('settings').listIndexes().toArray();
  } catch (err) {
    if (err?.code === 26 || err?.codeName === 'NamespaceNotFound') return null;
    throw err;
  }
}

function missingCompound(indexes, specs) {
  return specs.filter(({ keys, options }) => !indexes.some((i) => (i.name === options.name || same(i.key, keys)) && i.unique === true));
}

export async function relaxSettingsKeyUnique({ db, logger = console } = {}) {
  await import('../src/models/Setting.js'); // registers the Setting tenant indexes
  const indexes = await settingIndexes(db);
  if (!indexes) return { dropped: [], created: false };
  const missing = missingCompound(indexes, compoundSpecs());
  if (missing.length) return { deferred: true, reason: `per-tenant unique ${missing.map((s) => s.options.name).join(', ')} missing` };
  const coll = db.collection('settings');
  const dropped = [];
  for (const idx of indexes.filter((i) => same(i.key, KEY) && i.unique)) {
    await coll.dropIndex(idx.name);
    dropped.push(idx.name);
  }
  const after = await coll.listIndexes().toArray();
  let created = false;
  if (!after.some((i) => same(i.key, KEY))) {
    await coll.createIndex(KEY, { name: 'key_1', background: true });
    created = true;
  }
  if (dropped.length) logger.info?.(`[tenancy] settings: global unique ${dropped.join(', ')} replaced by a non-unique key index`);
  return { dropped, created };
}

export default {
  name: 'tenancy-014-settings-key-not-unique',
  version: '2.0.1',
  description: 'Multi mode: drop the legacy global unique settings.key_1 once the per-tenant compound unique exists',
  async deferredReason() {
    if (getTenancyMode() !== 'multi') return 'multi mode only (TENANCY_MODE=multi)';
    const { default: mongoose } = await import('mongoose');
    await import('../src/models/Setting.js');
    const indexes = await settingIndexes(mongoose.connection.db);
    if (!indexes) return null;
    const missing = missingCompound(indexes, compoundSpecs());
    return missing.length ? `per-tenant unique ${missing.map((s) => s.options.name).join(', ')} missing (tenancy-005-settings)` : null;
  },
  async up() {
    if (getTenancyMode() !== 'multi') return { deferred: true };
    const { default: mongoose } = await import('mongoose');
    return relaxSettingsKeyUnique({ db: mongoose.connection.db });
  },
};
