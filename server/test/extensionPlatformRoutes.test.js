import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import express from 'express';
import { createExtensionRegistry } from '../src/extensions/registry.js';
import { createApp } from '../src/app.js';
import Tenant from '../src/models/Tenant.js';
import Domain from '../src/models/Domain.js';
import StaffAccount from '../src/models/StaffAccount.js';
import Role from '../src/models/Role.js';
import RoleAssignment from '../src/models/RoleAssignment.js';
import Permission from '../src/models/Permission.js';
import { signStaffAccess } from '../src/services/staffSession.js';
import { signAccess } from '../src/services/session.js';
import { clearDomainHostCache } from '../src/middleware/tenantHost.js';

const saved = { ...process.env };
let server, base, platform, tenantToken, noPermission, player, tenant;
const registry = createExtensionRegistry({ findTenant: async () => ({ entitlements: { modules: [] } }) });
const router = express.Router().get('/', (req, res) => res.json({ ok: true }));
registry.register({ key: 'sample', platformRoutes: [{ path: '/probe', router }] });
registry.register({ key: 'ordinary' });

before(async () => {
  Object.assign(process.env, { TENANCY_MODE: 'multi', TENANCY_ENFORCEMENT: 'enforce', PLATFORM_HOST: 'platform.example.test', JWT_SECRET: 'player-test-secret', JWT_STAFF_SECRET: 'staff-test-secret' });
  await mongoose.connect('mongodb://127.0.0.1:27017/vip90_test_extension_platform');
  await mongoose.connection.dropDatabase();
  tenant = await Tenant.create({ key: 'sample-tenant', name: 'Sample', status: 'active' });
  await Domain.create({ tenantId: tenant._id, host: 'tenant.example.test', verifiedAt: new Date() });
  const permission = await Permission.create({ key: 'platform:tenants:manage', name: 'Manage', category: 'platform' });
  async function staff(name, scopeType, permitted) {
    const account = await StaffAccount.create({ email: `${name}@example.test`, username: name, password: 'test-only' });
    if (permitted) {
      const role = await Role.create({ name, displayName: name, permissions: [permission._id], scopeType, scopeId: null });
      await RoleAssignment.create({ staffId: account._id, roleId: role._id, scopeType, scopeId: null });
    }
    return signStaffAccess(account, { scopeType, scopeId: scopeType === 'tenant' ? tenant._id : null, amr: ['pwd', 'otp'] });
  }
  platform = await staff('platform-manager', 'platform', true);
  noPermission = await staff('platform-unprivileged', 'platform', false);
  tenantToken = await staff('tenant-staff', 'tenant', false);
  player = signAccess({ _id: new mongoose.Types.ObjectId(), tenantId: tenant._id, tokenVersion: 0 });
  server = createApp({ extensionRegistry: registry }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  clearDomainHostCache();
  if (mongoose.connection.readyState) { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); }
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
});
const request = (host, token, path = '/api/platform/modules/sample/probe') => fetch(`${base}${path}`, { headers: { 'X-Forwarded-Host': host, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });

test('platform routes are protected and independent of tenant entitlement', async () => {
  const allowed = await request('platform.example.test', platform);
  assert.equal(allowed.status, 200, await allowed.text());
  for (const token of [null, player, tenantToken, noPermission]) assert.ok([401, 403].includes((await request('platform.example.test', token)).status));
  assert.equal((await request('tenant.example.test', platform)).status, 404);
  assert.equal((await request('platform.example.test', platform, '/api/platform/modules/ordinary/probe')).status, 404);
});
test('platform route manifest validation', () => {
  for (const value of [null, {}, [null], [{ path: 'bad', router }], [{ path: '/', router: {} }]]) {
    assert.throws(() => createExtensionRegistry().register({ key: 'bad', platformRoutes: value }), /Invalid platformRoutes/);
  }
});
