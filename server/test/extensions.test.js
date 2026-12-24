import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createExtensionRegistry } from '../src/extensions/registry.js';
import { extensions } from '../src/extensions/index.js';
import { createApp } from '../src/app.js';
import { createUsersRouter } from '../src/routes/users.js';
import { createPublicModulesHandler } from '../src/routes/modules.js';
import { resolveTenantHost } from '../src/middleware/tenantHost.js';
import { errorHandler } from '../src/middleware/error.js';
import { runWithTenant, getCurrentTenantId } from '../src/tenancy/context.js';
import { setDefaultTenantId } from '../src/tenancy/defaultTenantId.js';
import { initChatSocket, sendTip, createRain } from '../src/services/chat.js';
import Tenant from '../src/models/Tenant.js';
import User from '../src/models/User.js';
import jwt from 'jsonwebtoken';
import fixture, { events } from './fixtures/extensions/fake-product/module.js';

const root = fileURLToPath(new URL('./fixtures/extensions/', import.meta.url));
const T1 = '100000000000000000000001';
const T2 = '100000000000000000000002';
const tenants = {
  [T1]: { _id: T1, entitlements: { modules: [] } },
  [T2]: { _id: T2, entitlements: { modules: ['nc'] } },
};
const originalMode = process.env.TENANCY_MODE;
process.env.TENANCY_MODE = 'single';
after(() => {
  setDefaultTenantId(null);
  if (originalMode === undefined) delete process.env.TENANCY_MODE; else process.env.TENANCY_MODE = originalMode;
});
const registry = () => createExtensionRegistry({ findTenant: async id => tenants[String(id)], currentTenantId: getCurrentTenantId });
async function serve(app, fn) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try { await fn(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

test('discovery ignores absent/legacy modules and loads a fixture manifest once', async () => {
  const r = registry();
  await r.discover(`${root}/absent`);
  assert.deepEqual(r.keys(), []);
  await r.discover(root);
  assert.deepEqual(r.keys(), ['nc']);
  assert.throws(() => r.register(fixture), /Duplicate extension/);
});

test('provider chain is per tenant; installed, absent and declining providers retain custodial default', async () => {
  const r = registry();
  await r.discover(root);
  const [a, b] = await Promise.all([r.productMode(tenants[T1]), r.productMode(tenants[T2])]);
  assert.deepEqual(a, { mode: 'custodial', disabledApiPrefixes: [] });
  assert.equal(b.mode, 'noncustodial');
  assert.deepEqual(await registry().productMode(tenants[T2]), a);
  const decline = registry();
  decline.register({ key: 'nc', productMode: () => null });
  assert.deepEqual(await decline.productMode(tenants[T2]), a);
  decline.register({ key: 'next', productMode: () => ({ mode: 'noncustodial', disabledApiPrefixes: [] }) });
  assert.equal((await decline.productMode({ entitlements: { modules: ['nc', 'next'] } })).mode, 'noncustodial');
});

test('HTTP gate and /api/modules metadata use the same tenant decision, including listing failures', async () => {
  const r = registry(); r.register(fixture);
  const app = express();
  app.use((req, res, next) => { req.tenant = { id: req.headers['x-test-tenant'] }; next(); });
  app.use(r.custodialGate);
  app.get('/api/bank', (req, res) => res.json({ ok: true }));
  app.get('/api/banking', (req, res) => res.json({ ok: true }));
  app.get('/api/modules', createPublicModulesHandler({ listModules: async () => { throw Error('offline'); },
    isModuleUsable: async () => true, productModeInfo: r.productModeInfo }));
  await serve(app, async base => {
    for (const [id, status] of [[T1, 200], [T2, 410]]) {
      const headers = { 'x-test-tenant': id };
      const response = await fetch(`${base}/api/bank`, { headers });
      assert.equal(response.status, status);
      assert.equal((await fetch(`${base}/API/BANK`, { headers })).status, status);
      if (status === 410) assert.equal((await response.json()).error.code, 'CUSTODIAL_DISABLED');
      assert.equal((await fetch(`${base}/api/banking`, { headers })).status, 200);
      const info = await fetch(`${base}/api/modules`, { headers });
      assert.equal(info.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await info.json(), { modules: [], ...await r.productModeInfo({ tenant: { id } }) });
    }
  });
});

test('gate re-resolves a staff-bound tenant and uses the full path inside a mounted router', async () => {
  const r = registry(); r.register(fixture);
  const req = { path: '/igames', originalUrl: '/api/admin/igames?tab=bonus', tenant: null };
  let next = 0;
  const res = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
  await r.custodialGate(req, res, () => next++);
  assert.equal(next, 1);
  req.tenant = { id: T2 };
  await r.custodialGate(req, res, () => next++);
  assert.equal(next, 1);
  assert.equal(res.statusCode, 410);
  assert.equal(res.body.error.code, 'CUSTODIAL_DISABLED');
  req.tenant = { id: T1 };
  await r.custodialGate(req, res, () => next++);
  assert.equal(next, 2);
});

test('real createApp mounts raw callbacks before JSON parsing and routes after it, using single default entitlement', async () => {
  const r = registry(); r.register(fixture);
  const raw = '{ "b": 2, "a":1 }';
  for (const [id, expected] of [[T1, 404], [T2, 200]]) {
    setDefaultTenantId(id);
    await serve(createApp({ extensionRegistry: r }), async base => {
      const response = await fetch(`${base}/api/extension/callback`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
      assert.equal(response.status, expected);
      if (expected === 200) assert.deepEqual(await response.json(), { raw, tenantId: id });
      const parsed = await fetch(`${base}/api/extension`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw });
      assert.equal(parsed.status, expected);
      if (expected === 200) assert.deepEqual(await parsed.json(), { parsed: { b: 2, a: 1 } });
      const info = await (await fetch(`${base}/api/modules`)).json();
      assert.equal(info.productMode, id === T2 ? 'noncustodial' : 'custodial');
    });
  }
  setDefaultTenantId(null);
});

test('single mode before provisioning and no-module CORE remain custodial without database lookup', async () => {
  const r = createExtensionRegistry({ findTenant: () => { throw Error('unexpected lookup'); } });
  assert.deepEqual(await r.productModeInfo({ tenant: { id: T1 } }), { productMode: 'custodial', disabledApiPrefixes: [] });
  await r.assertCustodialMoney(T2);
  const app = express();
  app.use(resolveTenantHost());
  app.get('/', async (req, res) => res.json(await r.productModeInfo(req)));
  await serve(app, async base => assert.equal((await (await fetch(base)).json()).productMode, 'custodial'));
});

test('authenticated /me extension routes merge before the base router and stay entitlement gated', async () => {
  const r = registry(); r.register(fixture);
  const auth = mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => ({ tokenVersion: 0, isActive: true }) }) }));
  const secret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'extension-test-signing-key';
  const app = express();
  app.use((req, res, next) => { req.tenant = { id: req.headers['x-test-tenant'] }; next(); });
  app.use('/api/users', createUsersRouter(r));
  app.use(errorHandler);
  try {
    await serve(app, async base => {
      assert.equal((await fetch(`${base}/api/users/me/extension`)).status, 401);
      const token = jwt.sign({ id: '100000000000000000000003', tokenVersion: 0 }, process.env.JWT_SECRET);
      for (const [id, status] of [[T1, 404], [T2, 200]]) {
        const res = await fetch(`${base}/api/users/me/extension`, { headers: { authorization: `Bearer ${token}`, 'x-test-tenant': id } });
        assert.equal(res.status, status);
        if (status === 200) assert.deepEqual(await res.json(), { tenantId: id, profile: true });
      }
    });
  } finally {
    auth.mock.restore();
    if (secret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = secret;
  }
});

test('money services and actual chat:tip/chat:rain handlers refuse noncustodial packets before balance access', async () => {
  const r = registry(); r.register(fixture);
  const gate = mock.method(extensions, 'assertCustodialMoney', r.assertCustodialMoney);
  // A fake socket drives the actual registered event callbacks and their packet tenant binding.
  let connect;
  const handlers = {}, emissions = [];
  const namespace = { use() {}, on(event, fn) { if (event === 'connection') connect = fn; } };
  initChatSocket({ of: () => namespace });
  let packet;
  const socket = { user: { id: 'unused' }, data: { tenantId: T2 },
    use(fn) { packet = fn; }, on(event, fn) { handlers[event] = fn; },
    emit(event, data) { emissions.push({ event, data }); } };
  connect(socket);
  try {
    for (const event of ['chat:tip', 'chat:rain']) {
      await new Promise((resolve, reject) => packet([event, {}], error => {
        if (error) return reject(error);
        Promise.resolve(handlers[event]({})).then(resolve, reject);
      }));
      assert.equal(emissions.at(-1).event, 'chat:error');
      assert.equal(emissions.at(-1).data.code, 'CUSTODIAL_DISABLED');
    }
    await assert.rejects(runWithTenant(T2, () => sendTip()), { status: 410, code: 'CUSTODIAL_DISABLED' });
    await assert.rejects(runWithTenant(T2, () => createRain()), { status: 410, code: 'CUSTODIAL_DISABLED' });
    await runWithTenant(T1, () => r.assertCustodialMoney());
    socket.data.tenantId = T1;
    await new Promise((resolve, reject) => packet(['chat:tip', {}], () => Promise.resolve(handlers['chat:tip']({})).then(resolve, reject)));
    assert.notEqual(emissions.at(-1).data.code, 'CUSTODIAL_DISABLED');
  } finally { gate.mock.restore(); }
});

test('singleton money gate resolves the actual single-mode default tenant entitlement', async () => {
  if (!extensions.keys().includes(fixture.key)) extensions.register(fixture);
  const query = mock.method(Tenant, 'findById', id => ({ select: () => ({ lean: async () => tenants[String(id)] }) }));
  try {
    setDefaultTenantId(T1);
    await extensions.assertCustodialMoney();
    setDefaultTenantId(T2);
    await assert.rejects(extensions.assertCustodialMoney(), { code: 'CUSTODIAL_DISABLED' });
  } finally { query.mock.restore(); setDefaultTenantId(null); }
});

test('jobs start once, stop once in reverse order with their handles and boot context', async () => {
  const r = registry(); r.register(fixture); events.length = 0;
  const context = { io: 'test-io' };
  await r.startJobs(context); await r.startJobs(context);
  await r.stopJobs(); await r.stopJobs();
  assert.deepEqual(events, [['start', context], ['stop', 'fixture-handle', context]]);
});

test('startup failure unwinds previous jobs; shutdown still attempts every job after a stop failure', async () => {
  const r = registry(); const calls = [];
  r.register({ key: 'first', jobs: { start: () => calls.push('first'), stop: () => calls.push('stop-first') } });
  r.register({ key: 'second', jobs: { start: () => { throw Error('start failed'); }, stop() {} } });
  await assert.rejects(r.startJobs({}), /start failed/);
  assert.deepEqual(calls, ['first', 'stop-first']);
  const s = registry();
  for (const key of ['a', 'b']) s.register({ key, jobs: { start() {}, stop() { calls.push(key); if (key === 'b') throw Error('stop failed'); } } });
  await s.startJobs({});
  await assert.rejects(s.stopJobs(), AggregateError);
  assert.deepEqual(calls.slice(-2), ['b', 'a']);
});
