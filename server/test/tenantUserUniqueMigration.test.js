import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { createMigrationRunner } from '../migrations/runner.js';
import migration from '../migrations/0010_tenancy_user_unique_per_tenant.js';

process.env.TENANCY_MODE = 'multi';
const { default: User } = await import('../src/models/User.js');
const { listTenantIndexes } = await import('../src/tenancy/indexRegistry.js');
const fields = ['username', 'email', 'walletAddress', 'phone', 'googleId', 'telegramId', 'palaceUserCode'];
const T1 = new mongoose.Types.ObjectId();
const T2 = new mongoose.Types.ObjectId();
const indexes = () => User.collection.listIndexes().toArray();

before(async () => {
  await mongoose.connect('mongodb://127.0.0.1:27017/core_test_t21_migration');
});
beforeEach(async () => {
  process.env.TENANCY_MODE = 'multi';
  await mongoose.connection.dropDatabase();
  await User.init();
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

async function legacyIndexes() {
  for (const field of fields) {
    await User.collection.createIndex({ [field]: 1 }, { unique: true, sparse: true, name: `legacy_${field}` });
  }
  await User.collection.createIndex({ auditMarker: 1 }, { unique: true, sparse: true });
  await User.collection.createIndex({ deletedAt: 1 }, { sparse: true });
}

function runner(records) {
  return createMigrationRunner({
    migrations: [migration], getApplied: async () => records,
    markApplied: async m => { records.push(m.name); },
  });
}

test('multi model declares no global identity uniques (autoIndex cannot recreate them)', () => {
  assert.equal(User.schema.options.autoIndex, null);
  for (const [keys, options] of User.schema.indexes()) {
    assert.equal(Boolean(options.unique && Object.keys(keys).some(k => fields.includes(k))), false);
  }
  assert.ok(User.schema.indexes().some(([keys, options]) => keys.palaceUserCode && options.sparse && !options.unique));
});

test('multi migration builds seven verified compounds, drops custom global uniques only, and runs twice', async () => {
  await legacyIndexes();
  const preserved = (await indexes()).filter(i => !fields.includes(Object.keys(i.key)[0]));
  await User.collection.insertOne({ tenantId: T1, username: 'shared', email: 'shared@migration.example.com' });
  await migration.up();
  const first = await indexes();
  assert.equal(first.some(i => i.name.startsWith('legacy_')), false);
  for (const spec of listTenantIndexes().filter(i => i.modelName === 'User' && i.options.unique)) {
    const actual = first.find(i => i.name === spec.options.name);
    assert.ok(actual);
    assert.equal(actual.unique, true);
    assert.deepEqual(actual.key, spec.keys);
    assert.deepEqual(actual.partialFilterExpression, spec.options.partialFilterExpression);
  }
  for (const index of preserved) assert.deepEqual(first.find(i => i.name === index.name), index);
  await User.collection.insertOne({ tenantId: T2, username: 'shared', email: 'shared@migration.example.com' });
  await migration.up();
  assert.deepEqual(await indexes(), first);
});

test('single mode defers without recording or dropping; later multi switch applies', async () => {
  await legacyIndexes();
  const before = await indexes();
  const records = [];
  process.env.TENANCY_MODE = 'single';
  assert.deepEqual(await migration.up(), { deferred: true });
  const result = await runner(records).applyAll();
  assert.equal(result.deferred.length, 1);
  assert.deepEqual(records, []);
  assert.deepEqual(await indexes(), before);
  process.env.TENANCY_MODE = 'multi';
  await runner(records).applyAll();
  assert.deepEqual(records, [migration.name]);
});

for (const field of fields) {
  test(`duplicate ${field} within one tenant refuses before dropping and records nothing`, async () => {
    // A different legacy unique index must survive every preflight failure.
    await User.collection.createIndex({ walletType: 1 }, { unique: true });
    const first = { tenantId: T1, username: 'first', email: 'first@migration.example.com', walletType: 'first', [field]: 'shared' };
    const second = { tenantId: T1, username: 'second', email: 'second@migration.example.com', walletType: 'second', [field]: 'shared' };
    await User.collection.insertMany([first, second]);
    const before = await indexes();
    const records = [];
    await assert.rejects(runner(records).applyAll(), new RegExp(`duplicate ${field} within a tenant`));
    assert.deepEqual(records, []);
    assert.deepEqual(await indexes(), before);
  });
}

test('a non-unique replacement with the expected name refuses and preserves legacy indexes', async () => {
  await legacyIndexes();
  await User.collection.createIndex({ tenantId: 1, username: 1 }, { name: 'tenant_username_uniq' });
  await assert.rejects(migration.up(), /incompatible definition/);
  assert.equal((await indexes()).filter(i => i.name.startsWith('legacy_')).length, 7);
});

test('an incompatible optional partial filter refuses and preserves global uniques', async () => {
  await legacyIndexes();
  await User.collection.createIndex({ tenantId: 1, phone: 1 }, {
    name: 'tenant_phone_uniq', unique: true, partialFilterExpression: { phone: { $exists: true } },
  });
  await assert.rejects(migration.up(), /incompatible definition/);
  assert.equal((await indexes()).filter(i => i.name.startsWith('legacy_')).length, 7);
});

test('missing and null optional identities may repeat; non-unique palace index is preserved', async () => {
  await User.collection.createIndex({ palaceUserCode: 1 }, { sparse: true });
  await User.collection.insertMany([
    { tenantId: T1, username: 'first', email: 'first@migration.example.com', phone: null, palaceUserCode: null },
    { tenantId: T1, username: 'second', email: 'second@migration.example.com', phone: null, palaceUserCode: null },
  ]);
  await migration.up();
  assert.ok((await indexes()).some(i => i.name === 'palaceUserCode_1' && !i.unique));
});


test('startup autoIndex conflict on legacy palaceUserCode unique does not prevent its explicit removal', async () => {
  await User.collection.dropIndex('palaceUserCode_1');
  await User.collection.createIndex({ palaceUserCode: 1 }, { unique: true, sparse: true });
  // Simulate a newly started process initializing against the legacy index.
  delete User.$init;
  await migration.up();
  const result = await indexes();
  assert.equal(result.some(i => i.name === 'palaceUserCode_1'), false);
  assert.ok(result.some(i => i.name === 'tenant_palaceUserCode_uniq' && i.unique));
});
