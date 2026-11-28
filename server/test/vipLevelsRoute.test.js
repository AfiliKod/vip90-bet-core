// UF-5: GET /api/vip/levels is public (no player token) and lists only the request
// tenant's active levels, in order, with the casino XP rate. VipLevel is tenant-owned,
// so the levels of another tenant never leak into the answer.
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import vipRoutes from '../src/routes/vip.js';
import VipLevel from '../src/models/VipLevel.js';
import Tenant from '../src/models/Tenant.js';
import { runWithTenant } from '../src/tenancy/context.js';
import { XP_RATES } from '../src/services/vip.js';

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_vip_levels_route';

let server;
let base;
let tenantA;
let tenantB;

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  tenantA = await Tenant.create({ name: 'Tenant A', key: 'vip-a' });
  tenantB = await Tenant.create({ name: 'Tenant B', key: 'vip-b' });

  await runWithTenant(tenantA._id, () => VipLevel.create([
    { level: 2, name: 'Silver', xpRequired: 1000, cashbackPercent: 2, rewardAmount: 10, benefits: ['faster payouts'] },
    { level: 1, name: 'Bronze', xpRequired: 0 },
    { level: 3, name: 'Gold', xpRequired: 5000, isActive: false },
  ]));
  await runWithTenant(tenantB._id, () => VipLevel.create([{ level: 1, name: 'Other-A', xpRequired: 0 }]));

  const app = express();
  // Host → tenant resolution happens before the router (tenantHost middleware); the
  // test stands in for it by putting the header's tenant into the request context.
  app.use((req, res, next) => runWithTenant(req.get('x-tenant-id'), next));
  app.use('/api/vip', vipRoutes);
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message })); // eslint-disable-line no-unused-vars
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api/vip`;
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const get = (tenantId) => fetch(`${base}/levels`, { headers: { 'x-tenant-id': String(tenantId) } });

describe('GET /api/vip/levels', () => {
  it('lists the request tenant\'s active levels in order, without a token', async () => {
    const res = await get(tenantA._id);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /public, max-age=60/);
    const body = await res.json();
    assert.deepEqual(body.levels.map((l) => l.level), [1, 2]);
    assert.deepEqual(body.levels[1], {
      level: 2,
      name: 'Silver',
      xpRequired: 1000,
      cashbackPercent: 2,
      rewardAmount: 10,
      rewardType: 'balance',
      benefits: ['faster payouts'],
      color: '#6b7280',
    });
    assert.equal(body.xpPerUnit, XP_RATES.casino);
  });

  it('another tenant sees only its own levels', async () => {
    const res = await get(tenantB._id);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.levels.map((l) => l.name), ['Other-A']);
  });
});