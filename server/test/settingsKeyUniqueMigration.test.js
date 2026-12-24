// tenancy-014-settings-key-not-unique (M1 rehearsal F3): on a database that predates tenancy, the global unique
// settings.key_1 survives tenancy-005; in multi mode it is replaced by the non-unique key index once the
// per-tenant compound unique exists. Single mode keeps it (deferred).
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import migration, { relaxSettingsKeyUnique } from '../migrations/0021_tenancy_settings_key_not_unique.js';

const TEST_MONGO_URI = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_settings_key_unique';
const quiet = { info() {}, warn() {} };
const COMPOUND = { tenantId: 1, scope: 1, brandId: 1, key: 1 };
const saved = process.env.TENANCY_MODE;

describe('tenancy-014 settings key_1', () => {
  let coll;
  before(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    // autoIndex off: the Setting model is compiled under TENANCY_MODE=single (unique key_1) by the first test, and
    // its background index build could recreate the unique key_1 while the migration rebuilds it non-unique.
    // Every index this file needs is created by hand.
    await mongoose.connect(TEST_MONGO_URI, { autoIndex: false });
    await mongoose.connection.dropDatabase();
    coll = mongoose.connection.db.collection('settings');
  });
  after(async () => {
    if (saved === undefined) delete process.env.TENANCY_MODE; else process.env.TENANCY_MODE = saved;
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(async () => {
    await coll.drop().catch(() => {});
    await coll.createIndex({ key: 1 }, { unique: true, name: 'key_1' });
  });
  const keyIndex = async () => (await coll.listIndexes().toArray()).find((i) => i.name === 'key_1');

  it('single mode: deferred, the global unique stays', async () => {
    process.env.TENANCY_MODE = 'single';
    await coll.createIndex(COMPOUND, { unique: true, name: 'tenant_setting_scope_brand_key_uniq' });
    assert.equal(await migration.deferredReason(), 'multi mode only (TENANCY_MODE=multi)');
    assert.deepEqual(await migration.up(), { deferred: true });
    assert.equal((await keyIndex()).unique, true);
  });

  it('multi mode without the compound unique: deferred, nothing dropped', async () => {
    process.env.TENANCY_MODE = 'multi';
    assert.match(await migration.deferredReason(), /tenant_setting_scope_brand_key_uniq missing/);
    const r = await relaxSettingsKeyUnique({ db: mongoose.connection.db, logger: quiet });
    assert.equal(r.deferred, true);
    assert.equal((await keyIndex()).unique, true);
  });

  it('multi mode with the compound unique: key_1 rebuilt non-unique, tenants may share a key; idempotent', async () => {
    process.env.TENANCY_MODE = 'multi';
    await coll.createIndex(COMPOUND, { unique: true, name: 'tenant_setting_scope_brand_key_uniq' });
    assert.equal(await migration.deferredReason(), null);
    assert.deepEqual(await migration.up(), { dropped: ['key_1'], created: true });
    const idx = await keyIndex();
    assert.ok(idx, 'the key index stays for lookups');
    assert.equal(idx.unique, undefined);
    const [t1, t2] = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    await coll.insertMany([
      { key: 'site.name', scope: 'tenant', tenantId: t1, brandId: null, value: 'One' },
      { key: 'site.name', scope: 'tenant', tenantId: t2, brandId: null, value: 'Two' },
    ]);
    await assert.rejects(coll.insertOne({ key: 'site.name', scope: 'tenant', tenantId: t1, brandId: null }), /E11000/,
      'the per-tenant unique still holds');
    assert.deepEqual(await migration.up(), { dropped: [], created: false });
  });
});
