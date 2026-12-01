/**
 * Upgrade suite row U2 (`scripts/upgrade-harness/assertions/inhouseRound.mjs`) on a synthetic
 * single-mode database: an account without `tenantId` is repaired by `restampTenantId()` and then
 * plays an in-house round. L2 needs an owner snapshot, so this keeps the assertion exercised.
 * Skipped when the in-house provider is not installed in this checkout.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Tenant from '../src/models/Tenant.js';
import User from '../src/models/User.js';
import { setDefaultTenantId } from '../src/tenancy/defaultTenantId.js';
import { checkInhouseRounds, inhouseProviderInstalled } from '../../scripts/upgrade-harness/assertions/inhouseRound.mjs';

const installed = inhouseProviderInstalled();
const saved = { mode: process.env.TENANCY_MODE, enforcement: process.env.TENANCY_ENFORCEMENT };
const restore = (key, value) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };

before(async () => {
  if (!installed) return;
  process.env.TENANCY_MODE = 'single';
  process.env.TENANCY_ENFORCEMENT = 'off';
  await mongoose.connect('mongodb://127.0.0.1:27017/vip90_test_upgrade_inhouse_restamp');
  await mongoose.connection.dropDatabase();
});

after(async () => {
  setDefaultTenantId(null);
  if (installed && mongoose.connection.readyState) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  restore('TENANCY_MODE', saved.mode);
  restore('TENANCY_ENFORCEMENT', saved.enforcement);
});

test('U2: the unstamped account is repaired, then both legacy accounts play a round', { skip: !installed && 'in-house provider not installed' }, async () => {
  const tenant = await Tenant.create({ key: 'default', name: 'Default', isDefault: true, status: 'active' });
  setDefaultTenantId(tenant._id); // as single-mode boot (runTenancyBoot) does
  const db = mongoose.connection.db;
  await db.collection('operators').insertOne({
    operatorKey: 'vip90', name: 'Local', apiKeyId: 'upgrade-test', apiKeySecretHash: 'x',
    walletCallbackUrl: 'http://127.0.0.1/callback', walletCallbackSecret: 'replaced-by-the-check', isActive: true,
  });
  for (const name of ['legacy_one', 'legacy_two']) {
    await User.create({ tenantId: tenant._id, username: name, email: `${name}@example.test`, password: 'test-only-password', role: 'user', balance: 50 });
  }
  const checks = await checkInhouseRounds({ db });
  const byName = Object.fromEntries(checks.map(c => [c.name, c]));
  for (const name of ['tenancy-restamp:stamps-unstamped-account', 'tenancy-restamp:idempotent',
    'inhouse-round:legacy-account', 'inhouse-round:legacy-account-without-tenantId-after-restamp']) {
    assert.ok(byName[name], `missing check ${name}: ${JSON.stringify(checks)}`);
    assert.equal(byName[name].ok, true, `${name}: ${byName[name].detail}`);
  }
  assert.equal(await User.countDocuments({ tenantId: tenant._id }), 2);
});
