import { getTenancyMode } from '../src/config/tenancy.js';
import { listTenantIndexes } from '../src/tenancy/indexRegistry.js';
import { runAsPlatform } from '../src/tenancy/context.js';

export default {
  name: 'tenancy-006-user-unique-per-tenant',
  version: '1.5.0',
  description: 'D3: replace global User identity uniques with verified per-tenant uniques in multi mode',
  /** List mode (`migrate.js --list`): why `up()` would defer now, or null. */
  deferredReason() {
    return getTenancyMode() !== 'multi' ? 'multi mode only (TENANCY_MODE=multi)' : null;
  },
  async up() {
    if (getTenancyMode() !== 'multi') return { deferred: true };

    return runAsPlatform('user-identity-unique-migration', async () => {
      // Raw collection access inspects indexes and duplicates across all tenants.
      // Import lazily so single-mode deferral has no model/index side effects.
      const { default: User } = await import('../src/models/User.js');
      // Settle startup autoIndex work. A legacy unique palaceUserCode_1 (or an
      // unmanaged unique index) can conflict with a schema non-unique definition;
      // that options conflict must not prevent this explicit migration from
      // inspecting the real indexes. Replacement creation/verification below is
      // authoritative and never ignores errors.
      await User.init().catch(error => {
        if (error.code !== 85 && error.code !== 86) throw error;
      });
      const collection = User.collection;
      const specs = listTenantIndexes().filter(i => i.modelName === 'User' && i.options.unique);
      if (specs.length !== 7) throw new Error('Expected seven User identity tenant unique indexes');

      // Check every identity before changing any index. Match the optional-field
      // partial filters exactly; missing/null optional identities may repeat.
      for (const { keys, options } of specs) {
        const field = Object.keys(keys).find(k => k !== 'tenantId');
        const duplicate = await collection.aggregate([
          ...(options.partialFilterExpression ? [{ $match: options.partialFilterExpression }] : []),
          { $group: { _id: { tenantId: '$tenantId', value: `$${field}` }, count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
          { $limit: 1 },
        ], { allowDiskUse: true }).next();
        // Do not include identities in logs/errors.
        if (duplicate) throw new Error(`User has duplicate ${field} within a tenant; refusing identity index migration`);
      }

      let indexes = await collection.listIndexes().toArray();
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const verify = (index, { keys, options }) => {
        if (!same(index.key, keys) || index.unique !== true || index.sparse
          || !same(index.partialFilterExpression, options.partialFilterExpression)
          || index.collation) {
          throw new Error(`User tenant index ${options.name} has an incompatible definition; refusing to drop global uniques`);
        }
      };
      for (const spec of specs) {
        const existing = indexes.filter(i => i.name === spec.options.name || same(i.key, spec.keys));
        if (existing.length) {
          for (const index of existing) verify(index, spec);
        } else {
          await collection.createIndex(spec.keys, { ...spec.options, background: true });
        }
      }

      // Verify the database's final definitions, not merely names or key patterns.
      indexes = await collection.listIndexes().toArray();
      for (const spec of specs) {
        const index = indexes.find(i => same(i.key, spec.keys));
        if (!index) throw new Error(`Missing User tenant index ${spec.options.name}`);
        verify(index, spec);
      }
      const fields = new Set(specs.map(s => Object.keys(s.keys)[1]));
      for (const index of indexes) {
        const keys = Object.keys(index.key);
        // Discover custom legacy names too. Preserve all non-unique, compound,
        // and unrelated indexes, even when they happen to have a familiar name.
        if (index.unique && keys.length === 1 && fields.has(keys[0])) {
          await collection.dropIndex(index.name);
        }
      }
    });
  },
};
