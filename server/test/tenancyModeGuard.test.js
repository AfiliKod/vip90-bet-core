import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { assertTenancyModeMatchesDatabase } from '../src/tenancy/modeGuard.js';

const TEST_MONGO_URI = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_mode_guard';

test.before(async () => {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  await mongoose.connect(TEST_MONGO_URI);
  await mongoose.connection.dropDatabase();
});

test.after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

// Raw driver writes only: importing Tenant would compile the model and defeat the
// guard's own no-model-compile property. Tenant.status: provisioning|active|suspended|closed.
async function seedTenants(statuses) {
  await mongoose.connection.db.collection('tenants').deleteMany({});
  if (statuses.length === 0) return;
  await mongoose.connection.db.collection('tenants').insertMany(
    statuses.map((status, i) => ({ key: `mode-guard-${i}`, name: `Tenant ${i}`, status }))
  );
}

const isMismatch = (err) =>
  err instanceof Error && err.code === 'TENANCY_MODE_MISMATCH' && /TENANCY_MODE=multi/.test(err.message);

test('single mode with 0 tenants passes', async () => {
  await seedTenants([]);
  await assert.doesNotReject(assertTenancyModeMatchesDatabase({ mode: 'single' }));
});

test('single mode with exactly 1 tenant passes (default-tenant install)', async () => {
  await seedTenants(['active']);
  await assert.doesNotReject(assertTenancyModeMatchesDatabase({ mode: 'single' }));
});

test('single mode with 2 live tenants throws TENANCY_MODE_MISMATCH', async () => {
  await seedTenants(['active', 'provisioning']);
  await assert.rejects(assertTenancyModeMatchesDatabase({ mode: 'single' }), isMismatch);
});

test('closed tenants do not count: single mode with 1 live + 1 closed passes', async () => {
  await seedTenants(['active', 'closed']);
  await assert.doesNotReject(assertTenancyModeMatchesDatabase({ mode: 'single' }));
});

test('multi mode with 2 tenants passes without counting', async () => {
  await seedTenants(['active', 'suspended']);
  await assert.doesNotReject(assertTenancyModeMatchesDatabase({ mode: 'multi' }));
});

test('autoIndex off: a model compiled after it gets no index until createIndexes runs', async () => {
  // Same ordering mechanism as server.js boot: disable autoIndex, let the guard
  // pass, re-enable, then build the indexes for the models compiled in between.
  mongoose.set('autoIndex', false);
  try {
    const schema = new mongoose.Schema({ handle: { type: String, unique: true } });
    const Probe = mongoose.model('ModeGuardProbe', schema);
    await Probe.init();
    await Probe.createCollection();
    const indexNames = async () =>
      (await mongoose.connection.db.collection(Probe.collection.name).listIndexes().toArray()).map((i) => i.name);

    assert.deepEqual(await indexNames(), ['_id_']);

    await seedTenants(['active']);
    await assertTenancyModeMatchesDatabase({ mode: 'single' });
    mongoose.set('autoIndex', true);
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).createIndexes()));

    assert.ok((await indexNames()).includes('handle_1'));
  } finally {
    mongoose.set('autoIndex', true);
    if (mongoose.models.ModeGuardProbe) mongoose.deleteModel('ModeGuardProbe');
    await mongoose.connection.dropCollection('modeguardprobes').catch(() => {});
  }
});
