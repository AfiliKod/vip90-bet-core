// core#118: the tenant admin API accepts a tenant StaffAccount token (multi mode). The staff path keeps the staff
// rules (2FA, cross-tenant refusal), takes permissions from the staff member's scoped roles, and audits the staff
// member as such; other tokens still go through requireAuth.
import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import express from 'express';
import jwt from 'jsonwebtoken';
import { requireAdminAuth, requireAdmin } from '../src/middleware/auth.js';
import { requirePermission } from '../src/services/permissions.js';
import { auditLog } from '../src/middleware/audit.js';
import { errorHandler } from '../src/middleware/error.js';
import StaffAccount from '../src/models/StaffAccount.js';
import Tenant from '../src/models/Tenant.js';
import Role from '../src/models/Role.js';
import RoleAssignment from '../src/models/RoleAssignment.js';
import Permission from '../src/models/Permission.js';
import AdminAction from '../src/models/AdminAction.js';
import { signStaffAccess } from '../src/services/staffSession.js';
import { runAsPlatform } from '../src/tenancy/context.js';

const base = process.env.TEST_MONGO_URI ? new URL(process.env.TEST_MONGO_URI) : new URL('mongodb://127.0.0.1:27017/');
base.pathname = '/vip90_test_staff_admin_auth';
let originalEnv;
let server; let url; let t1; let t2; let tokens;

test.before(async () => {
  originalEnv = { JWT_SECRET: process.env.JWT_SECRET, JWT_STAFF_SECRET: process.env.JWT_STAFF_SECRET, TENANCY_MODE: process.env.TENANCY_MODE };
  process.env.JWT_SECRET = 'c118-player-secret';
  process.env.JWT_STAFF_SECRET = 'c118-staff-secret';
  process.env.TENANCY_MODE = 'multi';
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  await mongoose.connect(base.toString());
  await mongoose.connection.dropDatabase();
  await Promise.all([StaffAccount, Tenant, Role, RoleAssignment, Permission].map((m) => m.createIndexes()));

  t1 = await Tenant.create({ key: 'c118-t1', name: 'T1' });
  t2 = await Tenant.create({ key: 'c118-t2', name: 'T2' });
  const [read] = await Permission.create([{ key: 'admin:settings:read', name: 'Read settings', category: 'settings' }]);
  const reader = await Role.create({ name: 'admin', displayName: 'Admin', permissions: [read._id], scopeType: 'tenant', scopeId: t1._id });
  const nothing = await Role.create({ name: 'support', displayName: 'Support', permissions: [], scopeType: 'tenant', scopeId: t1._id });
  const alice = await StaffAccount.create({ email: 'alice@c118.test', username: 'alice', password: 'pwd', status: 'active' });
  const bob = await StaffAccount.create({ email: 'bob@c118.test', username: 'bob', password: 'pwd', status: 'active' });
  await RoleAssignment.create({ staffId: alice._id, roleId: reader._id, scopeType: 'tenant', scopeId: t1._id });
  await RoleAssignment.create({ staffId: bob._id, roleId: nothing._id, scopeType: 'tenant', scopeId: t1._id });
  tokens = {
    alice: signStaffAccess(alice, { scopeType: 'tenant', scopeId: t1._id, amr: ['pwd', 'otp'] }),
    aliceNoOtp: signStaffAccess(alice, { scopeType: 'tenant', scopeId: t1._id, amr: ['pwd'] }),
    bob: signStaffAccess(bob, { scopeType: 'tenant', scopeId: t1._id, amr: ['pwd', 'otp'] }),
    player: jwt.sign({ aud: 'player', typ: 'player', sub: String(new mongoose.Types.ObjectId()), tid: String(t1._id) }, process.env.JWT_SECRET),
  };

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.tenant = { id: req.headers['x-test-tenant'] === 't2' ? t2._id : t1._id, brandId: null }; next(); });
  const r = express.Router();
  r.use(requireAdminAuth, requireAdmin, auditLog('ADMIN_ACTION'));
  r.get('/settings', requirePermission('admin:settings:read'), (req, res) => res.json({ actor: req.user }));
  app.use('/api/admin', r);
  app.use(errorHandler);
  server = app.listen(0);
  url = `http://127.0.0.1:${server.address().port}/api/admin/settings`;
});

test.after(async () => {
  server?.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [k, v] of Object.entries(originalEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const get = async (token, headers = {}) => {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, ...headers } });
  return { status: res.status, body: await res.json() };
};

test('a tenant staff member with the permission reaches the admin route as a staff principal, audited as staff', async () => {
  const r = await get(tokens.alice);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.actor.kind, 'staff');
  assert.equal(r.body.actor.username, 'alice');
  assert.equal(r.body.actor.role, 'admin');
  await new Promise((resolve) => setTimeout(resolve, 100));
  const row = await runAsPlatform('c118-test', () => AdminAction.findOne({ actorUsername: 'alice' }).lean());
  assert.equal(row?.actorKind, 'staff');
  assert.equal(row?.actorScope, 'tenant');
  assert.equal(String(row?.tenantId), String(t1._id));
});

test('permissions come from the staff member\'s own scoped roles', async () => {
  const r = await get(tokens.bob);
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'FORBIDDEN');
});

test('the staff rules hold: no 2FA → 403, another tenant\'s host → 403', async () => {
  assert.equal((await get(tokens.aliceNoOtp)).body.error.code, 'TWO_FACTOR_REQUIRED');
  const cross = await get(tokens.alice, { 'x-test-tenant': 't2' });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.error.code, 'CROSS_TENANT_ACCESS');
});

test('other tokens still go through requireAuth (a player token for an unknown user is refused)', async () => {
  const r = await get(tokens.player);
  assert.equal(r.status, 401);
  assert.equal(r.body.error.code, 'INVALID_TOKEN');
  const forged = await get(jwt.sign({ aud: 'staff', typ: 'staff', sub: 'x' }, 'wrong-secret'));
  assert.equal(forged.status, 401);
});
