// D-10: the odds feeds are expected to run only when sports betting is offered somewhere. One platform-wide feed set,
// so in multi mode any active tenant with the betting module enabled counts.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { isSportsBettingOffered } from '../src/services/syncFeedExpectation.js';

const deps = (over = {}) => ({
  connected: () => true,
  isLicensed: async () => true,
  enabledState: async () => false,
  activeTenantIds: async () => [],
  withTenant: (_id, fn) => fn(),
  ...over,
});

describe('isSportsBettingOffered (injected)', () => {
  test('no database: unknown', async () => {
    assert.equal(await isSportsBettingOffered(deps({ connected: () => false, mode: 'single' })), null);
  });

  test('single mode follows the install betting module; unlicensed is never offered', async () => {
    assert.equal(await isSportsBettingOffered(deps({ mode: 'single', enabledState: async () => true })), true);
    assert.equal(await isSportsBettingOffered(deps({ mode: 'single', enabledState: async () => false })), false);
    assert.equal(await isSportsBettingOffered(deps({ mode: 'single', enabledState: async () => null })), null);
    assert.equal(await isSportsBettingOffered(deps({ mode: 'single', isLicensed: async () => false, enabledState: async () => true })), false);
  });

  test('multi mode: offered when any active tenant enables betting, not when none does', async () => {
    let current = null;
    const enabled = new Map([['t1', false], ['t2', true]]);
    const multi = (ids) => deps({
      mode: 'multi',
      activeTenantIds: async () => ids,
      withTenant: async (id, fn) => { current = id; try { return await fn(); } finally { current = null; } },
      enabledState: async () => enabled.get(current) ?? false,
    });
    assert.equal(await isSportsBettingOffered(multi(['t1', 't2'])), true);
    assert.equal(await isSportsBettingOffered(multi(['t1'])), false);
    assert.equal(await isSportsBettingOffered(multi([])), false, 'no tenant has sports: nothing to watch');
  });

  test('multi mode: an unreadable tenant setting with no tenant offering it is unknown', async () => {
    assert.equal(await isSportsBettingOffered(deps({ mode: 'multi', activeTenantIds: async () => ['t1'], enabledState: async () => null })), null);
  });
});

/** The isolated test replica set the preload selected (`sh scripts/test-env.sh up`), with this file's database. */
function isolatedUri(db) {
  const base = process.env.TEST_MONGO_URI;
  if (!base) return null;
  const url = new URL(base);
  url.pathname = `/${db}`;
  return url.toString();
}

describe('isSportsBettingOffered (database, multi mode)', { skip: !isolatedUri('x') && 'no isolated test database (TEST_MONGO_URI)' }, () => {
  let Tenant, Setting, invalidateModules;
  const saved = process.env.TENANCY_MODE;
  before(async () => {
    process.env.TENANCY_MODE = 'multi';
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    await mongoose.connect(isolatedUri('vip90_test_sync_feed_expectation'));
    await mongoose.connection.dropDatabase();
    ({ default: Tenant } = await import('../src/models/Tenant.js'));
    ({ default: Setting } = await import('../src/models/Setting.js'));
    ({ invalidateModules } = await import('../src/modules/index.js'));
  });
  after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    if (saved === undefined) delete process.env.TENANCY_MODE; else process.env.TENANCY_MODE = saved;
  });

  test('reads each active tenant module setting; a closed tenant enabling betting does not count', async () => {
    const [nc, custodial, closed] = await Tenant.create([
      { key: 'nc-only', name: 'NC only', status: 'active' },
      { key: 'custodial', name: 'Custodial', status: 'active' },
      { key: 'closed-sports', name: 'Closed', status: 'closed' },
    ]);
    const row = (tenantId, value) => ({ key: 'module.betting.enabled', value, scope: 'tenant', tenantId, brandId: null });
    await Setting.collection.insertMany([row(closed._id, 'true'), row(nc._id, 'false')]);
    invalidateModules();
    assert.equal(await isSportsBettingOffered({ mode: 'multi' }), false, 'the live NC demo: no tenant has sports');
    await Setting.collection.insertOne(row(custodial._id, 'true'));
    invalidateModules();
    assert.equal(await isSportsBettingOffered({ mode: 'multi' }), true);
  });
});
