// Multi mode: the per-tenant seed (VIP levels, pages, templates, chat room, risk rules, segments) must be
// provisionable for a second tenant. The seed models used to declare single-field global uniques
// (level_1, slug_1, event_1, key_1, name_1), so the second tenant's seed failed with E11000.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';
const { default: migration, SEED_UNIQUE_FIELDS } = await import('../migrations/0014_tenancy_seed_unique_per_tenant.js');
const { provisionTenant } = await import('../src/platform/services/provisioningService.js');
const { runPlatformBootstrap } = await import('../src/platform/bootstrap.js');
const { buildCompoundIndexes } = await import('../src/tenancy/indexBuilder.js');

const TEST_MONGO_URI = process.env.TENANCY_TEST_MONGO_SEED || 'mongodb://127.0.0.1:27017/vip90_test_seed_unique';
const models = async () => Object.fromEntries(await Promise.all(Object.keys(SEED_UNIQUE_FIELDS)
  .map(async (name) => [name, (await import(`../src/models/${name}.js`)).default])));

before(async () => {
  await mongoose.connect(TEST_MONGO_URI);
  await mongoose.connection.dropDatabase();
  await runPlatformBootstrap({ env: { TENANCY_MODE: 'multi', TENANCY_ENFORCEMENT: 'enforce' } });
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('multi-mode seed models declare no single-field global unique (boot createIndexes cannot recreate them)', async () => {
  for (const [name, Model] of Object.entries(await models())) {
    for (const [keys, options] of Model.schema.indexes()) {
      const single = Object.keys(keys);
      assert.equal(Boolean(options.unique && single.length === 1 && SEED_UNIQUE_FIELDS[name].includes(single[0])), false,
        `${name}.${single[0]} is globally unique in multi mode`);
    }
  }
});

test('migration drops legacy global uniques, keeps tenant compounds and other indexes, and is idempotent', async () => {
  const all = await models();
  // A database that ran single mode (or an older multi release): only the legacy global uniques exist.
  for (const [name, fields] of Object.entries(SEED_UNIQUE_FIELDS)) {
    await all[name].collection.dropIndexes().catch(() => {});
    for (const f of fields) await all[name].collection.createIndex({ [f]: 1 }, { unique: true, name: `legacy_${f}` });
  }
  await all.VipLevel.collection.createIndex({ xpRequired: 1 });

  await migration.up();
  await migration.up();

  for (const [name, fields] of Object.entries(SEED_UNIQUE_FIELDS)) {
    const indexes = await all[name].collection.listIndexes().toArray();
    for (const f of fields) {
      assert.equal(indexes.some((i) => i.unique && Object.keys(i.key).join() === f), false, `${name}.${f}_1 dropped`);
      assert.ok(indexes.some((i) => i.unique && i.key.tenantId === 1 && i.key[f] === 1), `${name} tenant compound on ${f}`);
    }
  }
  assert.ok((await all.VipLevel.collection.listIndexes().toArray()).some((i) => i.name === 'xpRequired_1'), 'unrelated index kept');
});

test('two tenants are provisioned with the full seed each', async () => {
  const base = { legalEntity: { name: 'Seed Ltd', registrationNo: '1', address: 'x' }, entitlements: { modules: [] } };
  const a = await provisionTenant({ ...base, key: 'seed-a', name: 'Seed A', domain: 'a.seed.example.com', ownerEmail: 'a@seed.example.com', ownerUsername: 'seeda' });
  const b = await provisionTenant({ ...base, key: 'seed-b', name: 'Seed B', domain: 'b.seed.example.com', ownerEmail: 'b@seed.example.com', ownerUsername: 'seedb' });
  assert.equal(a.success, true);
  assert.equal(b.success, true);
  const all = await models();
  for (const [name, Model] of Object.entries(all)) {
    const [ca, cb] = await Promise.all([a, b].map((r) => Model.collection.countDocuments({ tenantId: new mongoose.Types.ObjectId(String(r.tenant?._id ?? r.tenantId)) })));
    assert.ok(ca > 0, `${name} seeded for tenant A`);
    assert.equal(ca, cb, `${name}: tenant B has the same seed as tenant A`);
  }
});

test('single mode defers', async () => {
  process.env.TENANCY_MODE = 'single';
  try {
    assert.match(String(migration.deferredReason()), /multi mode only/);
    assert.deepEqual(await migration.up(), { deferred: true });
  } finally { process.env.TENANCY_MODE = 'multi'; }
});
