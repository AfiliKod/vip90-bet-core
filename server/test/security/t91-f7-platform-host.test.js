/**
 * T9.1 F-7: in multi mode the platform console and platform/partner APIs live on PLATFORM_HOST only.
 *
 * - Multi mode without (or with an unusable) PLATFORM_HOST refuses to start (config + a real `server.js` boot).
 * - A registered tenant host answers 404 for /api/platform, /api/partner and /console; the platform host serves them.
 * - TRUST_PROXY: an origin that trusts only its real proxy does not let a direct client pick the host through
 *   X-Forwarded-Host; `true` is refused.
 * - Single mode is unchanged (no PLATFORM_HOST needed). Servers bind 127.0.0.1.
 */
const savedEnv = {};
for (const key of [
  'NODE_ENV', 'TENANCY_MODE', 'TENANCY_ENFORCEMENT', 'ADMIN_ALLOWED_IPS', 'PLATFORM_HOST', 'SCOPE_GATE_ENV',
  'JWT_SECRET', 'JWT_STAFF_SECRET', 'OPERATOR_SECRET_ENCRYPTION_KEY', 'AUDIT_RETENTION_DAYS', 'TRUST_PROXY',
]) {
  savedEnv[key] = process.env[key];
}
process.env.NODE_ENV = 'test';
process.env.TENANCY_MODE = 'multi';
process.env.TENANCY_ENFORCEMENT = 'enforce';
process.env.JWT_SECRET ||= 'f7_player_secret';
process.env.JWT_STAFF_SECRET ||= 'f7_staff_secret';
process.env.OPERATOR_SECRET_ENCRYPTION_KEY ||= 'c'.repeat(64);
process.env.PLATFORM_HOST = 'https://platform.f7.example.test';
process.env.AUDIT_RETENTION_DAYS = '';
delete process.env.ADMIN_ALLOWED_IPS;
delete process.env.SCOPE_GATE_ENV;
delete process.env.TRUST_PROXY;

import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import express from 'express';

const { default: Tenant } = await import('../../src/models/Tenant.js');
const { default: Domain } = await import('../../src/models/Domain.js');
const { createApp, parseTrustProxy } = await import('../../src/app.js');
const { clearDomainHostCache, isPlatformRequest } = await import('../../src/middleware/tenantHost.js');
const { validateTenancyStartup, parsePlatformHost } = await import('../../src/config/tenancy.js');

const SERVER_JS = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/server.js');
const TEST_DB = process.env.TENANCY_TEST_MONGO || 'mongodb://127.0.0.1:27017/vip90_test_t91_f7';
const PLATFORM = 'platform.f7.example.test';
const TENANT_HOST = 'op.f7.example.test';
const MULTI = { TENANCY_MODE: 'multi', JWT_STAFF_SECRET: 's', OPERATOR_SECRET_ENCRYPTION_KEY: 'k', PLATFORM_HOST: PLATFORM };
const PLATFORM_HOST_MISSING = 'TENANCY_MODE=multi requires PLATFORM_HOST (the platform console host, for example platform.example.com)';

let server;
let port;

function request(host, path, { headers = {} } = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers: { host, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let body;
        try { body = JSON.parse(text); } catch { body = undefined; }
        resolvePromise({ status: res.statusCode, body, text });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  await mongoose.connect(TEST_DB);
  await mongoose.connection.dropDatabase();
  const tenant = await Tenant.create({ key: 'f7-op', name: 'F7 Operator', status: 'active' });
  await Domain.create({ host: TENANT_HOST, tenantId: tenant._id, isPrimary: true, purpose: 'player', verifiedAt: new Date() });
  clearDomainHostCache();
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  port = server.address().port;
});

after(async () => {
  if (server) await new Promise((r) => server.close(r));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('multi mode requires a usable PLATFORM_HOST at startup; single mode does not', () => {
  assert.deepEqual(validateTenancyStartup(MULTI), []);
  assert.deepEqual(validateTenancyStartup({ ...MULTI, PLATFORM_HOST: '' }), [PLATFORM_HOST_MISSING]);
  assert.deepEqual(validateTenancyStartup({ ...MULTI, PLATFORM_HOST: '   ' }), [PLATFORM_HOST_MISSING]);
  for (const bad of ['platform.example.com/console', 'https://user:pw@platform.example.com', 'ftp://platform.example.com', 'platform.example.com?x=1']) {
    assert.deepEqual(validateTenancyStartup({ ...MULTI, PLATFORM_HOST: bad }),
      [`PLATFORM_HOST must be a host name, optionally with http(s):// and a port, without a path (got "${bad}")`]);
  }
  assert.deepEqual(validateTenancyStartup({}), []);
  assert.deepEqual(validateTenancyStartup({ TENANCY_MODE: 'single' }), []);
  assert.equal(parsePlatformHost('HTTPS://Platform.Example.com:443/'), 'platform.example.com');
  assert.equal(parsePlatformHost('platform.example.com:8443'), 'platform.example.com:8443');
});

test('server.js in multi mode without PLATFORM_HOST exits before serving, naming the variable', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'f7-boot-'));
  try {
    const child = spawn(process.execPath, [SERVER_JS], {
      cwd, // no .env here: only the variables below
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', PORT: '0',
        MONGODB_URI: 'mongodb://127.0.0.1:1/f7_never_used', JWT_SECRET: 'x', JWT_REFRESH_SECRET: 'y',
        TENANCY_MODE: 'multi', JWT_STAFF_SECRET: 's', OPERATOR_SECRET_ENCRYPTION_KEY: 'a'.repeat(64),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (c) => { output += c; });
    child.stderr.on('data', (c) => { output += c; });
    const code = await new Promise((r, reject) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`server.js did not exit: ${output.slice(-2000)}`)); }, 60_000);
      child.once('exit', (c) => { clearTimeout(timer); r(c); });
    });
    assert.equal(code, 1, output.slice(-2000));
    assert.ok(output.includes(PLATFORM_HOST_MISSING), output.slice(-2000));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('a tenant host answers 404 for platform, partner and console paths; the platform host serves them', async () => {
  for (const path of ['/api/platform/tenants', '/api/partner/metrics', '/console/', '/console/login']) {
    const onTenant = await request(TENANT_HOST, path);
    assert.equal(onTenant.status, 404, `${path} on the tenant host: ${onTenant.text}`);
  }
  const onPlatform = await request(PLATFORM, '/api/platform/tenants');
  assert.equal(onPlatform.status, 401, onPlatform.text);
  const partnerOnPlatform = await request(PLATFORM, '/api/partner/metrics');
  assert.equal(partnerOnPlatform.status, 401, partnerOnPlatform.text);
  // A port on the Host header does not change the platform host.
  assert.equal((await request(`${PLATFORM}:${port}`, '/api/platform/tenants')).status, 401);
  // An unregistered host is neither.
  assert.equal((await request('unknown.f7.example.test', '/api/platform/tenants')).status, 404);
});

test('production never falls back to path-based platform requests without PLATFORM_HOST', () => {
  const saved = { node: process.env.NODE_ENV, host: process.env.PLATFORM_HOST };
  try {
    delete process.env.PLATFORM_HOST;
    process.env.NODE_ENV = 'production';
    assert.equal(isPlatformRequest(TENANT_HOST, { path: '/api/platform/tenants' }), false);
    process.env.PLATFORM_HOST = PLATFORM;
    assert.equal(isPlatformRequest(PLATFORM, { path: '/api/health' }), true);
    assert.equal(isPlatformRequest(TENANT_HOST, { path: '/api/platform/tenants' }), false);
  } finally {
    process.env.NODE_ENV = saved.node;
    process.env.PLATFORM_HOST = saved.host;
  }
});

test('TRUST_PROXY: the real proxy only; a direct client cannot choose the host through X-Forwarded-Host', async () => {
  assert.equal(parseTrustProxy(undefined), 1);
  assert.equal(parseTrustProxy(''), 1);
  assert.equal(parseTrustProxy('2'), 2);
  assert.equal(parseTrustProxy('false'), false);
  assert.deepEqual(parseTrustProxy('10.0.0.2, loopback'), ['10.0.0.2', 'loopback']);
  assert.throws(() => parseTrustProxy('true'), /TRUST_PROXY=true trusts every hop/);

  const hostSeen = async (trust) => {
    const app = express();
    app.set('trust proxy', parseTrustProxy(trust));
    app.get('/', (req, res) => res.json({ hostname: req.hostname, platform: isPlatformRequest(req.hostname, req) }));
    const s = app.listen(0, '127.0.0.1');
    await new Promise((r) => s.once('listening', r));
    try {
      const res = await new Promise((r, reject) => {
        const req = http.request({
          host: '127.0.0.1', port: s.address().port, path: '/',
          headers: { host: TENANT_HOST, 'x-forwarded-host': PLATFORM },
        }, (response) => { let t = ''; response.on('data', (c) => { t += c; }); response.on('end', () => r(JSON.parse(t))); });
        req.on('error', reject);
        req.end();
      });
      return res;
    } finally {
      await new Promise((r) => s.close(r));
    }
  };
  // The hop-count default trusts whoever connects: a client reaching the origin picks the platform host.
  assert.deepEqual(await hostSeen(''), { hostname: PLATFORM, platform: true });
  // Trusting only the real proxy's address: the direct client's X-Forwarded-Host is ignored.
  assert.deepEqual(await hostSeen('10.0.0.2'), { hostname: TENANT_HOST, platform: false });
  // When the proxy is the connecting peer (here loopback), its X-Forwarded-Host is used.
  assert.deepEqual(await hostSeen('loopback'), { hostname: PLATFORM, platform: true });
});
