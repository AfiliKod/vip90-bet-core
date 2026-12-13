import { getTenancyMode } from '../src/config/tenancy.js';
import { listTenantIndexes } from '../src/tenancy/indexRegistry.js';
import { runAsPlatform } from '../src/tenancy/context.js';

/**
 * Fields of the per-tenant seed models (`platform/services/tenantSeed.js`) that single mode keeps globally
 * unique. In multi mode every tenant gets the same seed (VIP level 1, page slug "about", template key, …), so
 * a global unique makes the second tenant's provisioning fail with E11000. Each has a registered tenant
 * compound unique (`registerTenantIndexes`), which is what keeps them unique per tenant.
 */
export const SEED_UNIQUE_FIELDS = Object.freeze({
  VipLevel: ['level'],
  StaticPage: ['slug'],
  SystemMailTemplate: ['event'],
  SmsTemplate: ['key'],
  ChatRoom: ['name', 'slug'],
  RiskRule: ['name'],
  PlayerSegment: ['slug'],
});

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export default {
  name: 'tenancy-008-seed-unique-per-tenant',
  version: '1.6.0',
  description: 'Multi mode: replace the seed models\' global uniques (level, slug, event, key, name) with their verified tenant compounds',
  deferredReason() {
    return getTenancyMode() !== 'multi' ? 'multi mode only (TENANCY_MODE=multi)' : null;
  },
  async up() {
    if (getTenancyMode() !== 'multi') return { deferred: true };
    return runAsPlatform('seed-unique-per-tenant-migration', async () => {
      const dropped = [];
      for (const [modelName, fields] of Object.entries(SEED_UNIQUE_FIELDS)) {
        const { default: Model } = await import(`../src/models/${modelName}.js`);
        const collection = Model.collection;
        const specs = listTenantIndexes().filter((i) => i.modelName === modelName && i.options.unique);
        // Build (online) and verify the tenant replacement of every field before dropping anything.
        for (const field of fields) {
          const spec = specs.find((s) => s.keys.tenantId === 1 && s.keys[field] === 1);
          if (!spec) throw new Error(`${modelName}: no registered tenant unique index covers ${field}`);
          let indexes = await collection.listIndexes().toArray().catch((e) => (e.code === 26 ? [] : Promise.reject(e)));
          if (!indexes.some((i) => same(i.key, spec.keys))) {
            await collection.createIndex(spec.keys, { ...spec.options, background: true });
            indexes = await collection.listIndexes().toArray();
          }
          const built = indexes.find((i) => same(i.key, spec.keys));
          if (!built || built.unique !== true) throw new Error(`${modelName}: tenant index ${spec.options.name} is not unique`);
        }
        // Drop only single-field unique indexes on these fields (whatever their name); keep all others.
        for (const index of await collection.listIndexes().toArray()) {
          const keys = Object.keys(index.key);
          if (index.unique && keys.length === 1 && fields.includes(keys[0])) {
            await collection.dropIndex(index.name);
            dropped.push(`${collection.collectionName}.${index.name}`);
          }
        }
        // A field the multi-mode schema still indexes plainly (`index: true`, e.g. SystemMailTemplate.event) gets that
        // non-unique index here, so the end state does not depend on whether autoIndex ran before or after this drop.
        for (const field of fields) {
          if (!Model.schema.path(field)?.options?.index) continue;
          const present = (await collection.listIndexes().toArray()).some((i) => same(i.key, { [field]: 1 }));
          if (!present) await collection.createIndex({ [field]: 1 }, { background: true });
        }
      }
      return { dropped };
    });
  },
};
