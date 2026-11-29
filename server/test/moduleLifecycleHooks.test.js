/**
 * Module lifecycle hooks: `windDownRoutes` (a suspended or closed tenant keeps the routes a module
 * owes its players, e.g. exits) and `goLiveGates` (a module adds gates to the tenant go-live
 * checklist, which also gates suspended → active).
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Tenant from '../src/models/Tenant.js';
import Domain from '../src/models/Domain.js';
import { createExtensionRegistry } from '../src/extensions/registry.js';
import { extensions } from '../src/extensions/index.js';
import { resolveTenantHost, clearDomainHostCache } from '../src/middleware/tenantHost.js';
import { evaluateGoLiveChecklist } from '../src/platform/services/goLiveChecklist.js';
import { transitionTenantStatus } from '../src/platform/services/tenantLifecycle.js';
import { getCurrentTenantId } from '../src/tenancy/context.js';

const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_module_lifecycle_hooks';
const router = () => {};
const passing = { passed: true };

const lifecycleModule = (gate = async () => passing) => ({
  key: 'lifecycle-fixture',
  routes: [{ path: '/api/fixture', router }],
  windDownRoutes: ['/api/fixture'],
  goLiveGates: [{ key: 'ready', evaluate: (tenant) => gate(tenant) }],
});

let gateResult = async () => passing;
extensions.register(lifecycleModule((tenant) => gateResult(tenant)));

let entitled; let plain; let closed;

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  entitled = await Tenant.create({ key: 'wd-entitled', name: 'Entitled', status: 'suspended', entitlements: { modules: ['lifecycle-fixture'] } });
  plain = await Tenant.create({ key: 'wd-plain', name: 'Plain', status: 'suspended', entitlements: { modules: [] } });
  closed = await Tenant.create({ key: 'wd-closed', name: 'Closed', status: 'closed', entitlements: { modules: ['lifecycle-fixture'] } });
  await Domain.create([
    { host: 'entitled.wd.example.com', tenantId: entitled._id, isPrimary: true, verifiedAt: new Date() },
    { host: 'plain.wd.example.com', tenantId: plain._id, isPrimary: true, verifiedAt: new Date() },
    { host: 'closed.wd.example.com', tenantId: closed._id, isPrimary: true, verifiedAt: new Date() },
  ]);
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(() => {
  clearDomainHostCache();
  gateResult = async () => passing;
});

test('manifest validation: windDownRoutes are /api/ prefixes; goLiveGates need unique keys and evaluate', () => {
  const registry = createExtensionRegistry();
  assert.throws(() => registry.register({ key: 'a', windDownRoutes: '/api/x' }), /windDownRoutes/);
  assert.throws(() => registry.register({ key: 'b', windDownRoutes: ['/x'] }), /windDownRoutes/);
  assert.throws(() => registry.register({ key: 'c', windDownRoutes: ['/api/'] }), /windDownRoutes/);
  assert.throws(() => registry.register({ key: 'd', goLiveGates: {} }), /goLiveGates/);
  assert.throws(() => registry.register({ key: 'e', goLiveGates: [{ key: 'x' }] }), /goLiveGates/);
  assert.throws(() => registry.register({ key: 'f', goLiveGates: [{ key: 'x', evaluate() {} }, { key: 'x', evaluate() {} }] }), /duplicate/);
  assert.throws(() => registry.register({ key: 'g', goLiveGates: [{ key: 'Bad Key', evaluate() {} }] }), /gate key/);
  registry.register(lifecycleModule());
  const t = { entitlements: { modules: ['lifecycle-fixture'] } };
  assert.equal(registry.windDownRoute('/api/fixture/withdraw', t), true);
  assert.equal(registry.windDownRoute('/API/Fixture', t), true);
  assert.equal(registry.windDownRoute('/api/fixtures', t), false, 'prefix boundary');
  assert.equal(registry.windDownRoute('/api/fixture/withdraw', { entitlements: { modules: [] } }), false, 'not entitled');
  assert.deepEqual(registry.goLiveGates(t).map((g) => g.gate), ['lifecycle-fixture.ready']);
  assert.deepEqual(registry.goLiveGates({ entitlements: { modules: [] } }), []);
});

async function resolve(host, path) {
  const mw = resolveTenantHost({ getTenancyMode: () => 'multi', windDownRoute: (req, t) => extensions.windDownRoute(req.path, t) });
  const req = { hostname: host, headers: { host }, path };
  let status = null; let body = null; let tenant = null; let ambient = null; let passed = false;
  const res = { status(code) { status = code; return this; }, json(b) { body = b; return this; } };
  await new Promise((done, fail) => {
    const p = mw(req, res, (err) => {
      if (err) return fail(err);
      passed = true; tenant = req.tenant; ambient = getCurrentTenantId();
      return done();
    });
    Promise.resolve(p).then(() => { if (!passed) done(); }, fail);
  });
  return { status, body, tenant, ambient, passed };
}

test('a suspended tenant serves only an entitled module\'s wind-down routes, bound with its status', async () => {
  const exit = await resolve('entitled.wd.example.com', '/api/fixture/withdraw');
  assert.equal(exit.passed, true);
  assert.equal(String(exit.tenant.id), String(entitled._id));
  assert.equal(exit.tenant.status, 'suspended');
  assert.equal(String(exit.ambient), String(entitled._id));
  const other = await resolve('entitled.wd.example.com', '/api/casino/games');
  assert.equal(other.passed, false);
  assert.equal(other.status, 503);
  assert.equal(other.body.error, 'TENANT_SUSPENDED');
  const notEntitled = await resolve('plain.wd.example.com', '/api/fixture/withdraw');
  assert.equal(notEntitled.status, 503, 'the route belongs to a module the tenant is not entitled to');
});

test('a closed tenant serves only the wind-down routes (404 elsewhere)', async () => {
  const exit = await resolve('closed.wd.example.com', '/api/fixture/withdraw');
  assert.equal(exit.passed, true);
  assert.equal(exit.tenant.status, 'closed');
  const other = await resolve('closed.wd.example.com', '/api/auth/login');
  assert.equal(other.status, 404);
  assert.equal(other.body.error, 'TENANT_CLOSED');
});

test('an active tenant is bound without a status field (unchanged)', async () => {
  const t = await Tenant.create({ key: 'wd-active', name: 'Active', status: 'active', entitlements: { modules: ['lifecycle-fixture'] } });
  await Domain.create({ host: 'active.wd.example.com', tenantId: t._id, isPrimary: true, verifiedAt: new Date() });
  const r = await resolve('active.wd.example.com', '/api/fixture/withdraw');
  assert.equal(r.passed, true);
  assert.equal('status' in r.tenant, false);
});

test('module go-live gates join the checklist; a failing or throwing gate blocks, a non-entitled tenant has none', async () => {
  const ready = { legalEntity: { name: 'L', registrationNo: '1', address: 'A' }, checklist: { pspVerified: true, kycVerified: true, emailVerified: true } };
  const t = await Tenant.create({ key: 'wd-gates', name: 'Gates', status: 'suspended', entitlements: { modules: ['lifecycle-fixture'] }, ...ready });
  await Domain.create({ host: 'gates.wd.example.com', tenantId: t._id, isPrimary: true, verifiedAt: new Date(), tls: { status: 'active' } });
  let seen = null;
  gateResult = async (tenant) => { seen = tenant; return { passed: true, detail: 'ok' }; };
  let checklist = await evaluateGoLiveChecklist(t._id);
  assert.equal(String(seen._id), String(t._id), 'the gate receives the tenant');
  assert.deepEqual(checklist.gates['lifecycle-fixture.ready'], { passed: true, detail: 'ok', module: 'lifecycle-fixture' });
  assert.equal(checklist.allPassed, true);

  gateResult = async () => ({ passed: false, detail: 'chain checklist not ready' });
  checklist = await evaluateGoLiveChecklist(t._id);
  assert.equal(checklist.allPassed, false);
  assert.equal(checklist.gates['lifecycle-fixture.ready'].detail, 'chain checklist not ready');

  gateResult = async () => { throw new Error('rpc down'); };
  checklist = await evaluateGoLiveChecklist(t._id);
  assert.equal(checklist.gates['lifecycle-fixture.ready'].passed, false, 'fails closed');
  assert.match(checklist.gates['lifecycle-fixture.ready'].detail, /rpc down/);

  const none = await Tenant.create({ key: 'wd-nogate', name: 'No gate', status: 'provisioning', entitlements: { modules: [] } });
  assert.equal('lifecycle-fixture.ready' in (await evaluateGoLiveChecklist(none._id)).gates, false);
});

test('suspended → active is refused while a module gate fails, unless a platform force with a reason', async () => {
  const ready = { legalEntity: { name: 'L', registrationNo: '1', address: 'A' }, checklist: { pspVerified: true, kycVerified: true, emailVerified: true } };
  const t = await Tenant.create({ key: 'wd-resume', name: 'Resume', status: 'suspended', entitlements: { modules: ['lifecycle-fixture'] }, ...ready });
  await Domain.create({ host: 'resume.wd.example.com', tenantId: t._id, isPrimary: true, verifiedAt: new Date(), tls: { status: 'active' } });
  gateResult = async () => ({ passed: false, detail: 'not ready' });
  await assert.rejects(() => transitionTenantStatus(t._id, 'active', { actorScope: 'platform' }),
    (e) => e.code === 'CHECKLIST_INCOMPLETE' && /lifecycle-fixture\.ready/.test(e.message));
  assert.equal((await Tenant.findById(t._id).lean()).status, 'suspended');
  const forced = await transitionTenantStatus(t._id, 'active', { actorScope: 'platform', force: true, reason: 'incident closed' });
  assert.equal(forced.status, 'active');
  gateResult = async () => passing;
  await transitionTenantStatus(t._id, 'suspended', { actorScope: 'platform' });
  assert.equal((await transitionTenantStatus(t._id, 'active', { actorScope: 'platform' })).status, 'active');
});
